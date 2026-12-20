// Package pubid turns auto-increment database ids into opaque public ids.
//
// Database ids never cross the HTTP API: every id in a response is Encode(id),
// a 9-character base62 string ([0-9A-Za-z]); every id in a request goes
// through Parse, which also accepts the old plain numbers (canvas documents,
// node args and bookmarks saved before the switch still contain them).
//
// The mapping is a keyed permutation: a 4-round Feistel network over 48 bits
// whose round keys are derived from APP_KEY with HMAC-SHA256, so consecutive
// ids look unrelated and the mapping cannot be inverted without the key.
// The 48-bit result is spread over the 9-character space by a keyed "lane"
// (62^9 ≈ 48 × 2^48), so the leading character is not constant either; only
// the canonical lane decodes, so a random 9-character string is ~1/48 as
// likely to name a real id as the bare permutation would be.
//
// Changing APP_KEY changes every public id. Links, bookmarks and frontend
// caches holding old hashes stop resolving (legacy numeric ids keep working).
// Rotate APP_KEY only together with a deliberate break of public ids.
package pubid

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"sync/atomic"
)

const (
	// Len is the length of every encoded id.
	Len = 9
	// Max is the exclusive upper bound of encodable ids (2^48).
	Max      int64 = 1 << 48
	halfBits       = 24
	halfMask       = 1<<halfBits - 1
	rounds         = 4
	// lanes = floor(62^9 / 2^48): x = p + lane·2^48 stays below 62^9.
	lanes    = 48
	alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	// defaultKey is only used when SetKey was never called with a key (tests,
	// tools). Production always calls SetKey(APP_KEY) at startup.
	defaultKey = "creator-pubid-default-key"
)

type keySet struct {
	round [rounds][]byte
	lane  []byte
}

var current atomic.Pointer[keySet]

// SetKey derives the permutation keys from appKey (APP_KEY). Call it once at
// startup, before serving requests. An empty key falls back to a fixed
// development key (public ids are then guessable — never run production
// without APP_KEY).
func SetKey(appKey string) {
	if appKey == "" {
		appKey = defaultKey
	}
	ks := &keySet{}
	for i := 0; i < rounds; i++ {
		ks.round[i] = derive(appKey, "creator/pubid/v1/round/"+strconv.Itoa(i))
	}
	ks.lane = derive(appKey, "creator/pubid/v1/lane")
	current.Store(ks)
}

func keys() *keySet {
	if ks := current.Load(); ks != nil {
		return ks
	}
	SetKey("")
	return current.Load()
}

func derive(appKey, label string) []byte {
	m := hmac.New(sha256.New, []byte(appKey))
	m.Write([]byte(label))
	return m.Sum(nil)
}

func prf(key []byte, v uint64) uint64 {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], v)
	m := hmac.New(sha256.New, key)
	m.Write(buf[:])
	return binary.BigEndian.Uint64(m.Sum(nil)[:8])
}

func permute(v uint64, ks *keySet) uint64 {
	l, r := v>>halfBits&halfMask, v&halfMask
	for i := 0; i < rounds; i++ {
		l, r = r, l^(prf(ks.round[i], r)&halfMask)
	}
	return l<<halfBits | r
}

func unpermute(v uint64, ks *keySet) uint64 {
	l, r := v>>halfBits&halfMask, v&halfMask
	for i := rounds - 1; i >= 0; i-- {
		l, r = r^(prf(ks.round[i], l)&halfMask), l
	}
	return l<<halfBits | r
}

// Encode returns the public id of a database id. Ids outside (0, 2^48) have
// no public form and encode to "".
func Encode(id int64) string {
	if id <= 0 || id >= Max {
		return ""
	}
	ks := keys()
	p := permute(uint64(id), ks)
	x := p + (prf(ks.lane, p)%lanes)<<48
	var out [Len]byte
	for i := Len - 1; i >= 0; i-- {
		out[i] = alphabet[x%62]
		x /= 62
	}
	return string(out[:])
}

// Decode is the inverse of Encode. It rejects anything that is not exactly 9
// base62 characters or that is not the canonical encoding of an id in (0, 2^48).
func Decode(s string) (int64, bool) {
	if len(s) != Len {
		return 0, false
	}
	var x uint64
	for i := 0; i < Len; i++ {
		d := digit(s[i])
		if d < 0 {
			return 0, false
		}
		x = x*62 + uint64(d)
	}
	lane := x >> 48
	if lane >= lanes {
		return 0, false
	}
	ks := keys()
	p := x & (uint64(Max) - 1)
	if prf(ks.lane, p)%lanes != lane {
		return 0, false
	}
	id := int64(unpermute(p, ks))
	if id <= 0 || id >= Max {
		return 0, false
	}
	return id, true
}

func digit(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'A' && c <= 'Z':
		return int(c-'A') + 10
	case c >= 'a' && c <= 'z':
		return int(c-'a') + 36
	}
	return -1
}

// Parse accepts a public id (9 base62 characters) or, for documents saved
// before public ids existed, a plain decimal id of 1–15 digits. A 9-character
// string is always treated as a public id, even when it is all digits.
func Parse(s string) (int64, bool) {
	s = strings.TrimSpace(s)
	if len(s) == Len {
		return Decode(s)
	}
	if len(s) == 0 || len(s) > 15 {
		return 0, false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n <= 0 {
		return 0, false
	}
	return n, true
}

// FromAny reads an id out of decoded JSON / tool args: numbers are legacy ids,
// strings go through Parse. Anything else (or an invalid id) is 0.
func FromAny(v any) int64 {
	switch x := v.(type) {
	case float64:
		if x > 0 && x < 1e15 && x == float64(int64(x)) {
			return int64(x)
		}
	case float32:
		return FromAny(float64(x))
	case int:
		if x > 0 {
			return int64(x)
		}
	case int64:
		if x > 0 {
			return x
		}
	case int32:
		if x > 0 {
			return int64(x)
		}
	case uint64:
		if x > 0 && x < 1<<62 {
			return int64(x)
		}
	case json.Number:
		if n, err := x.Int64(); err == nil {
			if n > 0 {
				return n
			}
			return 0
		}
		n, _ := Parse(string(x))
		return n
	case string:
		n, _ := Parse(x)
		return n
	case ID:
		if x > 0 {
			return int64(x)
		}
	case *ID:
		if x != nil && *x > 0 {
			return int64(*x)
		}
	}
	return 0
}

// Of returns the public id for a response map: the encoded string, or nil
// when id is not a valid database id (so optional ids serialize as null).
func Of(id int64) any {
	if s := Encode(id); s != "" {
		return s
	}
	return nil
}

// OfNull is Of for nullable columns.
func OfNull(n sql.NullInt64) any {
	if !n.Valid {
		return nil
	}
	return Of(n.Int64)
}

// OfPtr is Of for optional ids held as pointers.
func OfPtr(p *int64) any {
	if p == nil {
		return nil
	}
	return Of(*p)
}

// List encodes a slice of ids (invalid ids are dropped).
func List(ids []int64) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if s := Encode(id); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// ID is a database id that serializes as its public id. It unmarshals from a
// public id, a legacy digit string, a JSON number or null.
type ID int64

// Int64 returns the database id.
func (id ID) Int64() int64 { return int64(id) }

// String returns the public id ("" for 0).
func (id ID) String() string { return Encode(int64(id)) }

// MarshalJSON emits the public id, or null for 0.
func (id ID) MarshalJSON() ([]byte, error) {
	s := Encode(int64(id))
	if s == "" {
		return []byte("null"), nil
	}
	return []byte(`"` + s + `"`), nil
}

// ErrInvalid is returned when a request carries something that is not an id.
var ErrInvalid = errors.New("pubid: invalid id")

// UnmarshalJSON accepts "<hash>", "123" (legacy), 123 (legacy), 0, "" and null.
func (id *ID) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if s == "null" || s == `""` || s == "0" {
		*id = 0
		return nil
	}
	if strings.HasPrefix(s, `"`) {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return err
		}
		if strings.TrimSpace(str) == "" {
			*id = 0
			return nil
		}
		n, ok := Parse(str)
		if !ok {
			return ErrInvalid
		}
		*id = ID(n)
		return nil
	}
	n := FromAny(json.Number(s))
	if n <= 0 {
		return ErrInvalid
	}
	*id = ID(n)
	return nil
}

// IDs converts ids to their public-id type (for JSON arrays).
func IDs(ids []int64) []ID {
	out := make([]ID, len(ids))
	for i, v := range ids {
		out[i] = ID(v)
	}
	return out
}

// PublicizeKeys walks decoded JSON (maps / slices) in place and rewrites the
// values of the named keys from database ids (numbers, digit strings, or lists
// of them) to public ids. Values that are already public ids stay as they are.
// Use it for stored JSON the backend wrote before public ids existed.
func PublicizeKeys(v any, keys ...string) any {
	set := make(map[string]bool, len(keys))
	for _, k := range keys {
		set[k] = true
	}
	publicize(v, set)
	return v
}

func publicize(v any, keys map[string]bool) {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			if keys[k] {
				x[k] = publicValue(val)
				continue
			}
			publicize(val, keys)
		}
	case []any:
		for _, it := range x {
			publicize(it, keys)
		}
	case []map[string]any:
		for _, it := range x {
			publicize(it, keys)
		}
	}
}

func publicValue(v any) any {
	switch x := v.(type) {
	case []any:
		out := make([]any, len(x))
		for i, it := range x {
			out[i] = publicValue(it)
		}
		return out
	case []int64:
		return List(x)
	case nil:
		return nil
	}
	if id := FromAny(v); id > 0 {
		return Encode(id)
	}
	return v
}
