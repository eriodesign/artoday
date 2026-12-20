// Package jobs stores the gateway's asynchronous media jobs.
package jobs

import (
	"strconv"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/gateway/provider"
)

// Status values of a job (docs/gateway-protocol.md).
const (
	Queued    = "queued"
	Running   = "running"
	Succeeded = "succeeded"
	Failed    = "failed"
	Cancelled = "cancelled"
)

// Job is one media generation. Output holds the protocol fields of a finished
// job (`data` for images, `output` for video and audio).
type Job struct {
	ID        string
	Kind      string
	Model     string
	Status    string
	Stage     string
	Progress  int
	Submitted bool // the request has left the gateway; it can no longer be withdrawn
	Handle    *provider.Handle
	Data      []map[string]any
	Output    map[string]any
	CostUSD   float64
	ErrCode   string
	ErrMsg    string
	Created   time.Time
	Updated   time.Time
}

func (j *Job) Terminal() bool {
	return j.Status == Succeeded || j.Status == Failed || j.Status == Cancelled
}

// Store keeps jobs. Implementations must be safe for concurrent use.
type Store interface {
	Create(kind, model string) Job
	Get(id string) (Job, bool)
	// Update applies fn to the job under the store's lock and returns the result.
	Update(id string, fn func(*Job)) (Job, bool)
	// Done is closed when the job reaches a terminal status.
	Done(id string) <-chan struct{}
}

// Memory is an in-process Store. Finished jobs are kept for Retention.
type Memory struct {
	Retention time.Duration

	mu   sync.Mutex
	next uint64
	jobs map[string]*entry
}

type entry struct {
	job  Job
	done chan struct{}
}

func NewMemory() *Memory {
	// Seed from the clock so ids stay unique across restarts.
	return &Memory{Retention: time.Hour, next: uint64(time.Now().UnixMilli()) * 1000, jobs: map[string]*entry{}}
}

func (m *Memory) Create(kind, model string) Job {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.gc()
	m.next++
	now := time.Now()
	j := Job{ID: "job_" + strconv.FormatUint(m.next, 10), Kind: kind, Model: model, Status: Queued, Stage: Queued, Progress: 1, Created: now, Updated: now}
	m.jobs[j.ID] = &entry{job: j, done: make(chan struct{})}
	return j
}

func (m *Memory) Get(id string) (Job, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.jobs[normalize(id)]
	if !ok {
		return Job{}, false
	}
	return e.job, true
}

func (m *Memory) Update(id string, fn func(*Job)) (Job, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.jobs[normalize(id)]
	if !ok {
		return Job{}, false
	}
	wasTerminal := e.job.Terminal()
	fn(&e.job)
	e.job.Updated = time.Now()
	if !wasTerminal && e.job.Terminal() {
		close(e.done)
	}
	return e.job, true
}

func (m *Memory) Done(id string) <-chan struct{} {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e, ok := m.jobs[normalize(id)]; ok {
		return e.done
	}
	closed := make(chan struct{})
	close(closed)
	return closed
}

func (m *Memory) gc() {
	cutoff := time.Now().Add(-m.Retention)
	for id, e := range m.jobs {
		if e.job.Terminal() && e.job.Updated.Before(cutoff) {
			delete(m.jobs, id)
		}
	}
}

// normalize accepts "job_123" and "123".
func normalize(id string) string {
	id = strings.TrimSpace(id)
	if !strings.HasPrefix(id, "job_") {
		return "job_" + id
	}
	return id
}
