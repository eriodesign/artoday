package agent

import (
	"math"
	"net"
	"net/url"
	"strconv"
	"strings"

	"creator-backend/internal/pubid"
)

// Reference is a board element the user @-mentioned or selected, sent along
// with a board request so tools can address it by its label or ID.
type Reference struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Kind      string `json:"kind"` // image | video | text
	URL       string `json:"url"`
	RemoteURL string `json:"remote_url,omitempty"`
	Role      string `json:"role,omitempty"` // "" | first_frame | last_frame | mark | style | character | product | scene
	Text      string `json:"text,omitempty"`
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
	// Each Group contains views of one person. Use TalentID to load identity details and verify consent.
	Group    string   `json:"group,omitempty"`
	View     string   `json:"view,omitempty"`
	TalentID pubid.ID `json:"talent_id,omitempty"` // Public ID or legacy number
	// prepareRefs loads identity only from the server database to avoid trusting client descriptions.
	identity string
}

// key returns the most precise handle for passing this reference as a tool arg.
func (r Reference) key() string {
	return firstNonEmpty(r.ID, r.Label, r.URL)
}

// resolvedRef is a reference arg after resolution against the request.
type resolvedRef struct {
	URL    string
	Remote string
	ID     string
}

func isMediaURL(v string) bool {
	return strings.HasPrefix(v, "http://") || strings.HasPrefix(v, "https://") ||
		strings.HasPrefix(v, "/storage/") || strings.HasPrefix(v, "data:")
}

// isPublicURL reports whether the engine can fetch u directly (not a loopback,
// private-network or local dev host).
func isPublicURL(u string) bool {
	if !strings.HasPrefix(u, "https://") && !strings.HasPrefix(u, "http://") {
		return false
	}
	parsed, err := url.Parse(u)
	if err != nil {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".localhost") {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
			return false
		}
	}
	return true
}

func isExternalHTTPS(u string) bool {
	return strings.HasPrefix(strings.TrimSpace(u), "https://") && isPublicURL(strings.TrimSpace(u))
}

func normalizeRefKey(v string) string {
	v = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(v), "@"))
	return strings.ToLower(strings.Join(strings.Fields(v), ""))
}

// resolveRef resolves a tool argument such as a mention, label, element ID or
// raw media URL — to the local URL, the public CDN URL (if known) and the
// board element id (if any).
func (e *Engine) resolveRef(req *StreamRequest, v string) (string, string, string, bool) {
	v = strings.TrimSpace(v)
	if v == "" || req == nil {
		return "", "", "", false
	}
	key := normalizeRefKey(v)
	bare := strings.TrimPrefix(v, "@")
	for _, r := range req.References {
		if (r.ID != "" && r.ID == bare) || (r.Label != "" && normalizeRefKey(r.Label) == key) {
			u := firstNonEmpty(r.URL, r.RemoteURL)
			if u == "" {
				return "", "", "", false
			}
			return u, r.RemoteURL, r.ID, true
		}
	}
	if isMediaURL(v) {
		for _, r := range req.References {
			if r.URL == v || (r.RemoteURL != "" && r.RemoteURL == v) {
				return firstNonEmpty(r.URL, r.RemoteURL), r.RemoteURL, r.ID, true
			}
		}
		remote := ""
		if isPublicURL(v) {
			remote = v
		}
		return v, remote, "", true
	}
	return "", "", "", false
}

// resolveRefArg resolves a single string arg.
func (e *Engine) resolveRefArg(req *StreamRequest, v string) (resolvedRef, bool) {
	u, remote, id, ok := e.resolveRef(req, v)
	return resolvedRef{URL: u, Remote: remote, ID: id}, ok
}

// resolveRefList resolves an array arg ([]any / []string / comma separated string).
func (e *Engine) resolveRefList(req *StreamRequest, raw any) []resolvedRef {
	var items []string
	switch v := raw.(type) {
	case []any:
		for _, it := range v {
			if s, ok := it.(string); ok {
				items = append(items, s)
			}
		}
	case []string:
		items = v
	case string:
		for _, s := range strings.Split(v, ",") {
			items = append(items, s)
		}
	}
	out := make([]resolvedRef, 0, len(items))
	seen := map[string]bool{}
	for _, it := range items {
		r, ok := e.resolveRefArg(req, it)
		if !ok || seen[r.URL] {
			continue
		}
		seen[r.URL] = true
		out = append(out, r)
	}
	return out
}

func (req *StreamRequest) refByID(id string) *Reference {
	if req == nil || id == "" {
		return nil
	}
	for i := range req.References {
		if req.References[i].ID == id {
			return &req.References[i]
		}
	}
	return nil
}

func (req *StreamRequest) refWithRole(role string) *Reference {
	if req == nil {
		return nil
	}
	for i := range req.References {
		r := &req.References[i]
		if r.Role == role && r.Kind == "image" && firstNonEmpty(r.URL, r.RemoteURL) != "" {
			return r
		}
	}
	return nil
}

// plainImageRefs returns image references without a special role, in order.
func (req *StreamRequest) plainImageRefs() []Reference {
	if req == nil {
		return nil
	}
	var out []Reference
	for _, r := range req.References {
		if r.Kind == "image" && r.Role == "" && firstNonEmpty(r.URL, r.RemoteURL) != "" {
			out = append(out, r)
		}
	}
	return out
}

// generationRefs returns image references usable as generation references:
// untagged references and those with person, product, scene or style roles.
func (req *StreamRequest) generationRefs() []Reference {
	if req == nil {
		return nil
	}
	var out []Reference
	for _, r := range req.References {
		switch r.Role {
		case "", "character", "product", "scene", "style":
			if r.Kind == "image" && firstNonEmpty(r.URL, r.RemoteURL) != "" {
				out = append(out, r)
			}
		}
	}
	return out
}

// videoRefs returns video references attached or selected on the board, in order.
func (req *StreamRequest) videoRefs() []Reference {
	if req == nil {
		return nil
	}
	var out []Reference
	for _, r := range req.References {
		if r.Kind == "video" && firstNonEmpty(r.URL, r.RemoteURL) != "" {
			out = append(out, r)
		}
	}
	return out
}

func refKeys(refs []Reference) []string {
	out := make([]string, 0, len(refs))
	for _, r := range refs {
		out = append(out, r.key())
	}
	return out
}

func refIDs(refs []resolvedRef) []string {
	out := make([]string, 0, len(refs))
	for _, r := range refs {
		if r.ID != "" {
			out = append(out, r.ID)
		}
	}
	return out
}

// engineImage returns the form of an image the engine can consume: the public
// CDN URL when known, otherwise an inline PNG data URL.
func (e *Engine) engineImage(r resolvedRef) (string, error) {
	if isPublicURL(r.Remote) {
		return r.Remote, nil
	}
	if isPublicURL(r.URL) {
		return r.URL, nil
	}
	return e.Storage.NormalizeImageForRustAI(r.URL)
}

// visionImage returns a cheap image URL for vision LLM input.
func (e *Engine) visionImage(r resolvedRef, maxSide int) (string, error) {
	if isPublicURL(r.Remote) {
		return r.Remote, nil
	}
	if isPublicURL(r.URL) {
		return r.URL, nil
	}
	if thumb, err := e.Storage.ThumbnailDataURL(r.URL, maxSide); err == nil {
		return thumb, nil
	}
	return e.Storage.NormalizeImageForRustAI(r.URL)
}

// refDims returns the pixel size of a resolved image, preferring the size the
// board reported for that element.
func (e *Engine) refDims(req *StreamRequest, r resolvedRef) (int, int) {
	if ref := req.refByID(r.ID); ref != nil && ref.Width > 0 && ref.Height > 0 {
		return ref.Width, ref.Height
	}
	for _, ref := range req.References {
		if ref.URL == r.URL && ref.Width > 0 && ref.Height > 0 {
			return ref.Width, ref.Height
		}
	}
	return e.Storage.ImageSize(r.URL)
}

var supportedAspects = []string{"1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "21:9"}

// nearestAspect maps pixel dimensions to the closest supported aspect ratio.
func nearestAspect(w, h int) string {
	return nearestAspectIn(w, h, supportedAspects)
}

// nearestAspectIn maps pixel dimensions to the closest ratio in list.
func nearestAspectIn(w, h int, list []string) string {
	if w <= 0 || h <= 0 {
		return ""
	}
	target := math.Log(float64(w) / float64(h))
	best, bestDiff := "1:1", math.MaxFloat64
	for _, a := range list {
		aw, ah := aspectParts(a)
		d := math.Abs(math.Log(aw/ah) - target)
		if d < bestDiff {
			best, bestDiff = a, d
		}
	}
	return best
}

func aspectParts(a string) (float64, float64) {
	parts := strings.SplitN(a, ":", 2)
	if len(parts) != 2 {
		return 1, 1
	}
	w, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	h, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	if err1 != nil || err2 != nil || w <= 0 || h <= 0 {
		return 1, 1
	}
	return w, h
}
