package gateway

import (
	"fmt"
	"io"
	"net/http"
	"sync"
)

// InprocBaseURL is the base URL the backend uses for the in-process gateway.
// Requests to it never touch the network.
const InprocBaseURL = "http://gateway.internal"

// Transport returns a RoundTripper that serves every request with h in the
// same process. The response is returned as soon as the handler writes its
// header, so server-sent events stream instead of being buffered.
func Transport(h http.Handler) http.RoundTripper { return inproc{h} }

type inproc struct{ h http.Handler }

func (t inproc) RoundTrip(req *http.Request) (*http.Response, error) {
	pr, pw := io.Pipe()
	rw := &pipeResponse{header: http.Header{}, pw: pw, ready: make(chan struct{})}
	sreq := req.Clone(req.Context())
	sreq.RequestURI = req.URL.RequestURI()
	sreq.RemoteAddr = "127.0.0.1:0"
	if sreq.Body == nil {
		sreq.Body = http.NoBody
	}
	go func() {
		defer func() {
			if v := recover(); v != nil {
				rw.WriteHeader(http.StatusInternalServerError)
				_ = pw.CloseWithError(fmt.Errorf("gateway panic: %v", v))
				return
			}
			rw.WriteHeader(http.StatusOK) // no-op when already written
			_ = pw.Close()
		}()
		t.h.ServeHTTP(rw, sreq)
	}()
	select {
	case <-rw.ready:
	case <-req.Context().Done():
		_ = pr.CloseWithError(req.Context().Err())
		return nil, req.Context().Err()
	}
	return &http.Response{
		Status:        fmt.Sprintf("%d %s", rw.code, http.StatusText(rw.code)),
		StatusCode:    rw.code,
		Proto:         "HTTP/1.1",
		ProtoMajor:    1,
		ProtoMinor:    1,
		Header:        rw.sent,
		Body:          pr,
		ContentLength: -1,
		Request:       req,
	}, nil
}

type pipeResponse struct {
	header http.Header
	sent   http.Header
	pw     *io.PipeWriter
	code   int
	once   sync.Once
	ready  chan struct{}
}

func (r *pipeResponse) Header() http.Header { return r.header }

func (r *pipeResponse) WriteHeader(code int) {
	r.once.Do(func() {
		r.code = code
		r.sent = r.header.Clone()
		close(r.ready)
	})
}

func (r *pipeResponse) Write(b []byte) (int, error) {
	r.WriteHeader(http.StatusOK)
	return r.pw.Write(b)
}

// Flush is a no-op: pipe writes block until the client reads them.
func (r *pipeResponse) Flush() {}
