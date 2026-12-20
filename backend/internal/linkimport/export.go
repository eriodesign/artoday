package linkimport

import (
	"net/http"
	"net/url"
	"time"
)

// SafeClient shares the product importer's SSRF controls with other callers such as webhook delivery.
// Use only public HTTP(S) on ports 80 and 443. Dial the validated IP, revalidate redirects and ignore proxy settings.
func (p Policy) SafeClient(timeout time.Duration) *http.Client { return p.newClient(timeout) }

// CheckURL validates the scheme, port, credentials and host before any request.
func (p Policy) CheckURL(u *url.URL) error { return p.checkURL(u) }
