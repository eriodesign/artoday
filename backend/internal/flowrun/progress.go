package flowrun

import (
	"slices"
	"time"
)

// Keep short-lived phases visible between polls. Completed steps and their
// validated outputs remain the durable history. Never keep token history.
const maxProgressEvents = 64

type ProgressUpdate struct {
	Index    int      `json:"index"`
	Progress Progress `json:"progress"`
}

// WatchProgress is for the authenticated owner on the running instance.
// Subscribe before reading the snapshot so the first delta cannot be lost.
// A closed channel means a durable change or a slow consumer: reload the
// authorised snapshot. No reader is allowed to stall a paid job.
func (s *Service) WatchProgress(runID, uid int64) (<-chan ProgressUpdate, func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if uid <= 0 || s.activeUser[runID] != uid || len(s.watchers[runID]) >= 6 {
		return nil, nil
	}
	if s.watchers[runID] == nil {
		s.watchers[runID] = map[chan ProgressUpdate]struct{}{}
	}
	ch := make(chan ProgressUpdate, 32)
	s.watchers[runID][ch] = struct{}{}
	return ch, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.watchers[runID], ch)
		if len(s.watchers[runID]) == 0 {
			delete(s.watchers, runID)
		}
	}
}

// Caller holds s.mu. A new snapshot will include persisted results, signed
// media, charges and access changes, without duplicating the HTTP read path.
func (s *Service) refreshWatchers(runID int64) {
	for ch := range s.watchers[runID] {
		close(ch)
	}
	delete(s.watchers, runID)
}

func (s *Service) recordProgress(runID int64, index int, p Progress, history bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.progress[runID] == nil {
		s.progress[runID] = map[int]map[string]Progress{}
	}
	if s.progress[runID][index] == nil {
		s.progress[runID][index] = map[string]Progress{}
	}
	active := s.progress[runID][index]
	prev, exists := active[p.Ref]
	if exists && prev.Attempt > p.Attempt {
		return
	}
	p.Pct = min(100, max(0, p.Pct))
	if p.Pct > 0 && p.PctSource == "" {
		p.PctSource = "stage"
	}
	same := exists && prev.Attempt == p.Attempt && prev.Text == p.Text && prev.Pct == p.Pct && prev.PctSource == p.PctSource
	if same && prev.DraftScript == p.DraftScript {
		return
	}
	p.UpdatedAt = time.Now()
	active[p.Ref] = p
	for ch := range s.watchers[runID] {
		select {
		case ch <- ProgressUpdate{Index: index, Progress: p}:
		default:
			close(ch)
			delete(s.watchers[runID], ch)
		}
	}
	if !history || same {
		return
	}
	if s.events[runID] == nil {
		s.events[runID] = map[int][]Progress{}
	}
	p.DraftScript = ""
	events := s.events[runID][index]
	if len(events) == maxProgressEvents {
		events = slices.Delete(events, 0, 1)
	}
	s.events[runID][index] = append(events, p)
}

func (s *Service) Live(runID int64) map[int]map[string]Progress {
	active, _ := s.LiveSnapshot(runID, false)
	return active
}

// LiveSnapshot copies both views under the same lock. Other readers of a
// shared work see status but never an unvalidated script or transient events.
func (s *Service) LiveSnapshot(runID int64, ownerDetail bool) (map[int]map[string]Progress, map[int][]Progress) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[int]map[string]Progress{}
	for k, active := range s.progress[runID] {
		if len(active) == 0 {
			continue
		}
		out[k] = make(map[string]Progress, len(active))
		for ref, p := range active {
			if !ownerDetail {
				p.DraftScript = ""
			}
			out[k][ref] = p
		}
	}
	events := map[int][]Progress{}
	if ownerDetail {
		for k, history := range s.events[runID] {
			events[k] = slices.Clone(history)
		}
	}
	return out, events
}
