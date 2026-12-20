package rustai

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestImageRejectionInSubmitAndPolling(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		poll   bool
	}{
		{400, `{"error":{"code":"content_policy_violation","message":"内容未通过审核，请调整输入。"}}`, false},
		{200, `    {"error":{"code":"content_policy_violation","message":"private diagnostic"}}`, false},
		{200, `{"status":"failed","error_code":"content_policy_violation","error_message":"任务失败"}`, true},
		{200, `{"data":{"status":"failed","error":{"message":"prompt or image unsafe"}}}`, true},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(tc.status); fmt.Fprint(w, tc.body) }))
		c := NewClient(srv.URL, "test")
		c.pollInterval = time.Millisecond
		var err error
		if tc.poll {
			_, err = c.PollJob(context.Background(), "test", "123", time.Second, nil)
		} else {
			_, err = c.postMedia(context.Background(), "test", "image", ImageRequest{})
		}
		srv.Close()
		if err == nil || Retryable(err) || FriendlyError(err, "") != contentRejectionMessage {
			t.Fatalf("unexpected error: %v for %s", err, tc.body)
		}
	}
}
