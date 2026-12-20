package rustai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestMediaSlotsCountEachShotAndReleaseOnFailure(t *testing.T) {
	var calls, polls, videos atomic.Int32
	both := make(chan struct{})
	resume := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(resume) })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/images/generations":
			fmt.Fprintf(w, `{"job_id":"%d"}`, calls.Add(1))
		case strings.HasPrefix(r.URL.Path, "/v1/jobs/"):
			if polls.Add(1) == 2 {
				close(both)
			}
			<-resume
			fmt.Fprintf(w, `{"status":"done","data":[{"url":"https://cdn.example.com%s.jpg"}]}`, r.URL.Path)
		case r.URL.Path == "/v1/videos/generations":
			if videos.Add(1) == 1 {
				http.Error(w, "failed", http.StatusBadGateway)
				return
			}
			fmt.Fprint(w, `{"video_url":"https://example.test/1.mp4"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	defer unblock()
	client := NewClientWithMediaLimit(server.URL, "test", 2)
	client.pollInterval = time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		res, err := client.GenerateImage(ctx, "", ImageRequest{Model: "demo", N: 4}, nil)
		if err == nil && len(res.URLs) != 4 {
			err = fmt.Errorf("got %d of 4 shots", len(res.URLs))
		}
		result <- err
	}()
	select {
	case <-both:
	case <-ctx.Done():
		t.Fatal("two shots did not start")
	}
	short, stop := context.WithTimeout(ctx, 30*time.Millisecond)
	_, err := client.GenerateVideo(short, "", VideoRequest{}, nil)
	stop()
	if !errors.Is(err, context.DeadlineExceeded) || calls.Load() != 2 || videos.Load() != 0 {
		t.Fatalf("oversubscribed or cancelled late: %v %d %d", err, calls.Load(), videos.Load())
	}
	unblock()
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if _, err := client.GenerateVideo(ctx, "", VideoRequest{}, nil); err == nil || len(client.mediaSlots) != 0 {
		t.Fatalf("failed video must release its slot: %v", err)
	}
	if _, err := client.GenerateVideo(ctx, "", VideoRequest{}, nil); err != nil || calls.Load() != 4 || videos.Load() != 2 {
		t.Fatalf("slot not reusable: %v shots=%d videos=%d", err, calls.Load(), videos.Load())
	}
}

func TestConcurrentCatalogSharesOnlySameKey(t *testing.T) {
	var requests atomic.Int32
	ready, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 2 {
			close(ready)
		}
		<-release
		code := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		fmt.Fprintf(w, `{"data":[{"id":"demo","modality":"image","code":"%s"}]}`, code)
	}))
	defer server.Close()
	defer unblock()
	client := NewClient(server.URL, "")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for i := range 40 {
		key := []string{"one", "two"}[i%2]
		wg.Add(1)
		go func() {
			defer wg.Done()
			m, err := client.ListModels(ctx, key, false)
			if err != nil || len(m) != 1 || m[0].Code != key {
				t.Errorf("unexpected account catalog: %v %#v", err, m)
			}
		}()
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal("catalog fetches for separate keys blocked each other")
	}
	canceled, stop := context.WithCancel(ctx)
	stop()
	if _, err := client.ListModels(canceled, "one", false); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled waiter: %v", err)
	}
	unblock()
	wg.Wait()
	if n := requests.Load(); n != 2 {
		t.Fatalf("got %d calls, expected one per key", n)
	}
}
