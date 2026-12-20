package flowrun

import (
	"testing"
	"time"
)

func TestViralProgressSnapshotScopeAndHistory(t *testing.T) {
	s := NewService(nil, nil, nil)
	start := time.Now()
	p := Progress{Ref: "plan1", Attempt: 1, Text: "正在编写口播台词…", Pct: 70, StartedAt: start, DraftScript: "Hi"}
	s.recordProgress(1, 0, p, true)
	p.DraftScript += " there"
	s.recordProgress(1, 0, p, true)
	s.recordProgress(1, 1, Progress{Ref: "plan2", Text: "读取原片"}, true)
	live, history := s.LiveSnapshot(1, true)
	if got := live[0]["plan1"]; got.DraftScript != "Hi there" || got.UpdatedAt.Before(start) || got.StartedAt != start || got.PctSource != "stage" {
		t.Fatalf("missing draft or timestamps: %+v", got)
	}
	if len(history[0]) != 1 || history[0][0].DraftScript != "" || history[1][0].Ref != "plan2" {
		t.Fatal("token history or cross-item leak", history)
	}
	if others, events := s.LiveSnapshot(1, false); others[0]["plan1"].DraftScript != "" || len(events) > 0 {
		t.Fatal("private updates leaked", others, events)
	}
	if otherRun, events := s.LiveSnapshot(2, true); len(otherRun)+len(events) != 0 {
		t.Fatal("cross-run leak")
	}
	delete(live[0], "plan1")
	history[0][0].Text = "mutated"
	live, history = s.LiveSnapshot(1, true)
	if live[0]["plan1"].Text != p.Text || history[0][0].Text != p.Text {
		t.Fatal("mutating snapshots altered the service")
	}
	for i := 1; i < 100; i++ {
		s.recordProgress(1, 0, Progress{Ref: "plan1", Attempt: 2, Text: "渲染中", Pct: i, PctSource: "provider"}, true)
	}
	s.recordProgress(1, 0, p, true) // obsolete callback
	live, history = s.LiveSnapshot(1, true)
	if got := live[0]["plan1"]; got.Attempt != 2 || got.Pct != 99 || got.DraftScript != "" || got.PctSource != "provider" {
		t.Fatal("stale attempt or wrong source", got)
	}
	if len(history[0]) != maxProgressEvents || history[0][0].Pct != 100-maxProgressEvents {
		t.Fatal("unbounded or misordered progress")
	}
}

func TestViralProgressWatchOwnerDisconnectAndBackpressure(t *testing.T) {
	s := NewService(nil, nil, nil)
	s.activeUser[1] = 5
	if ch, _ := s.WatchProgress(1, 6); ch != nil {
		t.Fatal("another user subscribed")
	}
	if ch, _ := s.WatchProgress(2, 5); ch != nil {
		t.Fatal("inactive run subscribed")
	}
	slow, stop := s.WatchProgress(1, 5)
	defer stop()
	fast, cancel := s.WatchProgress(1, 5)
	for i := 0; i <= cap(slow); i++ {
		s.recordProgress(1, 0, Progress{Ref: "video", Pct: i}, true)
		if got := <-fast; got.Progress.Pct != i {
			t.Fatal("lost progress for active reader", got)
		}
	}
	if len(s.watchers[1]) != 1 {
		t.Fatal("slow reader retained")
	}
	cancel()
	if len(s.watchers) != 0 {
		t.Fatal("subscribers leaked")
	}
}
