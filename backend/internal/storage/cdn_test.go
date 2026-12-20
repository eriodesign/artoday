package storage

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"testing/iotest"
)

type cdnTransport func(*http.Request) (*http.Response, error)

func (fn cdnTransport) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func TestInspectGeneratedEditRetriesOnlySameCDNRead(t *testing.T) {
	const ref = "https://cdn.example.com/storage/generated/portrait.png"
	var src bytes.Buffer
	if err := png.Encode(&src, image.NewRGBA(image.Rect(0, 0, 3, 4))); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name      string
		codes     []int
		wantImage bool
	}{
		{"temporary error then partial body", []int{503, 0, 200}, true},
		{"bounded", []int{404, 404, 404}, false},
		{"access denied", []int{403}, false},
		{"cancelled", []int{408}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			s := New(t.TempDir(), 0)
			calls := 0
			s.Client.Transport = cdnTransport(func(req *http.Request) (*http.Response, error) {
				if req.Method != http.MethodGet || req.URL.String() != ref || calls >= len(tc.codes) {
					t.Fatalf("unexpected request %s %s", req.Method, req.URL)
				}
				code := tc.codes[calls]
				calls++
				if code == 0 {
					short := io.MultiReader(bytes.NewReader(src.Bytes()[:16]), iotest.ErrReader(io.ErrUnexpectedEOF))
					return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(short)}, nil
				}
				if code == 408 {
					cancel()
				}
				return &http.Response{StatusCode: code, Body: io.NopCloser(bytes.NewReader(src.Bytes()))}, nil
			})
			raw, w, h, dropped := s.InspectGeneratedEdit(ctx, ref)
			if calls != len(tc.codes) || (len(raw) > 0) != tc.wantImage || dropped || tc.wantImage && (w != 3 || h != 4 || !bytes.Equal(raw, src.Bytes())) {
				t.Fatalf("requests=%d bytes=%d size=%dx%d dropped=%v", calls, len(raw), w, h, dropped)
			}
		})
	}
}

func TestGeneratedImageDirectCDN(t *testing.T) {
	s := New(t.TempDir(), 0)
	s.Client.Transport = cdnTransport(func(req *http.Request) (*http.Response, error) {
		t.Fatal("unexpected request", req.URL)
		return nil, nil
	})
	const link = "https://cdn.example.com/storage/generated/Blue.PNG?token=test"
	f, err := s.GeneratedImage(link, "jpg")
	if err != nil || f.URL != link || f.DiskPath != "" || f.Filename != "Blue.PNG" || f.MimeType != "image/png" || f.AssetType != "image" {
		t.Fatalf("%+v %v", f, err)
	}
	if _, err := s.DiskPathFromURL(link); err == nil {
		t.Fatal("CDN URL treated as a local file")
	}
	if files, _ := os.ReadDir(s.BaseDir); len(files) > 0 {
		t.Fatal("unexpected file")
	}
	for _, u := range []string{"https://cdn.example.com.evil.test/i.png", "http://cdn.example.com/i", "https://foo@cdn.example.com/i", "https://cdn.example.com:555/i", "https://cdn.example.com/", "/storage/foo.png"} {
		if IsImageCDN(u) {
			t.Fatal(u)
		}
	}
	local, err := s.GeneratedImage("data:image/png;base64,iVBORw0KGgo=", "png")
	if err != nil || !strings.HasPrefix(local.URL, "/storage/generated/") {
		t.Fatal("lost inline fallback", err)
	}
}
