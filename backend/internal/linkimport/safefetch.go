package linkimport

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

// SSRF safeguards for external links.
//   - Permit HTTP and HTTPS on ports 80 and 443 only.
//   - Reject the host if any address is loopback, private, link-local, CGNAT, multicast, unspecified or IPv6 ULA.
//   - A custom DialContext connects to the validated IP to prevent DNS rebinding.
//   - Recheck each of up to three redirects and ignore proxy environment variables.

// BlockedError means the destination is not allowed (private address, bad port or scheme).
type BlockedError struct{ Reason string }

func (e *BlockedError) Error() string { return "blocked destination: " + e.Reason }

// Policy decides which destinations may be fetched. The zero value is the production policy.
type Policy struct {
	// AllowIP reports whether an address may be dialled (default: PublicIP).
	AllowIP func(ip netip.Addr) bool
	// AllowPort reports whether a TCP port may be used (default: 80 and 443 only).
	AllowPort func(port string) bool
	// Resolve looks up a host name (default: net.DefaultResolver).
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
}

func (p Policy) allowIP(ip netip.Addr) bool {
	if p.AllowIP != nil {
		return p.AllowIP(ip.Unmap())
	}
	return PublicIP(ip)
}

func (p Policy) allowPort(port string) bool {
	if p.AllowPort != nil {
		return p.AllowPort(port)
	}
	return port == "80" || port == "443"
}

func (p Policy) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(strings.Trim(host, "[]")); err == nil {
		return []netip.Addr{ip}, nil
	}
	if p.Resolve != nil {
		return p.Resolve(ctx, host)
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	return ips, err
}

var blockedPrefixes = func() []netip.Prefix {
	var out []netip.Prefix
	for _, s := range []string{
		"0.0.0.0/8",       // "this" network
		"100.64.0.0/10",   // CGNAT
		"192.0.0.0/24",    // IETF protocol assignments
		"192.0.2.0/24",    // TEST-NET-1
		"198.18.0.0/15",   // benchmarking
		"198.51.100.0/24", // TEST-NET-2
		"203.0.113.0/24",  // TEST-NET-3
		"240.0.0.0/4",     // reserved + broadcast
		"::/96",           // IPv4-compatible (deprecated)
		"64:ff9b::/96",    // NAT64 could reach internal IPv4
		"64:ff9b:1::/48",  // local-use NAT64
		"100::/64",        // discard
		"2001::/32",       // Teredo
		"2001:db8::/32",   // documentation
		"2002::/16",       // 6to4 embeds arbitrary IPv4
		"fec0::/10",       // deprecated site-local
	} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

// PublicIP reports whether ip is a public unicast address safe to fetch from.
func PublicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() || ip.IsMulticast() {
		return false
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return false
		}
	}
	return true
}

// checkURL validates scheme, host, userinfo, port and literal IPs before any request.
func (p Policy) checkURL(u *url.URL) error {
	if u == nil {
		return &BlockedError{Reason: "empty url"}
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
	default:
		return &BlockedError{Reason: "scheme " + u.Scheme}
	}
	if u.User != nil {
		return &BlockedError{Reason: "userinfo"}
	}
	host := u.Hostname()
	if host == "" {
		return &BlockedError{Reason: "empty host"}
	}
	if !p.allowPort(portOf(u)) {
		return &BlockedError{Reason: "port " + portOf(u)}
	}
	if ip, err := netip.ParseAddr(host); err == nil && !p.allowIP(ip) {
		return &BlockedError{Reason: "address " + ip.String()}
	}
	return nil
}

func portOf(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	if strings.EqualFold(u.Scheme, "http") {
		return "80"
	}
	return "443"
}

// dialContext resolves the host itself, rejects the dial if any address is not
// allowed, then connects to a vetted IP (never re-resolving the name).
func (p Policy) dialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if !p.allowPort(port) {
		return nil, &BlockedError{Reason: "port " + port}
	}
	ips, err := p.resolve(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("no address for %s", host)
	}
	for _, ip := range ips {
		if !p.allowIP(ip) {
			return nil, &BlockedError{Reason: "address " + ip.Unmap().String()}
		}
	}
	d := net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}
	var lastErr error
	for _, ip := range ips {
		conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip.Unmap().String(), port))
		if err == nil {
			return conn, nil
		}
		lastErr = err
	}
	return nil, lastErr
}

const maxRedirects = 3

var errTooManyRedirects = errors.New("too many redirects")

// CheckRawURL validates a raw URL string against the policy.
func (p Policy) CheckRawURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return &BlockedError{Reason: "invalid url"}
	}
	return p.checkURL(u)
}

// NewSafeClient builds an SSRF-safe HTTP client using this policy.
func (p Policy) NewSafeClient(timeout time.Duration) *http.Client {
	return p.newClient(timeout)
}

// newClient builds the SSRF-safe client: vetted dialing, no proxy, every redirect re-checked.
func (p Policy) newClient(timeout time.Duration) *http.Client {
	tr := &http.Transport{
		Proxy:                 nil,
		DialContext:           p.dialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   6 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   6,
		IdleConnTimeout:       30 * time.Second,
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxRedirects {
				return errTooManyRedirects
			}
			return p.checkURL(req.URL)
		},
	}
}

const browserUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

type response struct {
	Body        []byte
	ContentType string
	FinalURL    *url.URL
	Status      int
	Truncated   bool
}

// errTooLarge: the body is over the limit and truncation is not allowed.
var errTooLarge = errors.New("response too large")

// get fetches u with the safe client. limitFor picks the body limit from the
// response content type; with truncate the body is cut at the limit instead of failing.
func get(ctx context.Context, c *http.Client, p Policy, u *url.URL, accept, referer string, limitFor func(contentType string) (int64, bool)) (*response, error) {
	if err := p.checkURL(u); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Accept", accept)
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
	if referer != "" {
		req.Header.Set("Referer", referer)
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if i := strings.IndexByte(ct, ';'); i >= 0 {
		ct = strings.TrimSpace(ct[:i])
	}
	out := &response{ContentType: ct, FinalURL: resp.Request.URL, Status: resp.StatusCode}
	if resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return out, nil
	}
	limit, truncate := limitFor(ct)
	if resp.ContentLength > limit && !truncate {
		return nil, errTooLarge
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > limit {
		if !truncate {
			return nil, errTooLarge
		}
		body, out.Truncated = body[:limit], true
	}
	out.Body = body
	return out, nil
}
