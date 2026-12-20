package flowrun

import (
	"context"
	"log"
	"time"
)

// A slot may be waiting for the other slot to release an account's last
// execution permit. The other process cannot invoke this process's dispatch.
func (s *Service) RetryQueue(ctx context.Context) {
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := s.dispatchPending(ctx); err != nil && ctx.Err() == nil {
				log.Printf("[flowrun] check queue: %v", err)
			}
		}
	}
}

func (s *Service) dispatchPending(ctx context.Context) error {
	rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT user_id FROM ai_flow_runs WHERE runner=? AND status='queued'`, s.Instance)
	if err != nil {
		return err
	}
	defer rows.Close()
	var users []int64
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return err
		}
		users = append(users, uid)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, uid := range users {
		s.dispatch(uid)
	}
	return nil
}

// Drain runs after HTTP admission and the queue retry loop have stopped.
// Never cancel a paid step or treat a database outage as an empty queue.
func (s *Service) Drain() {
	for {
		s.activeWG.Wait()
		var pending int
		err := s.DB.QueryRow(`SELECT COUNT(*) FROM ai_flow_runs WHERE runner=? AND status IN ('running','queued')`, s.Instance).Scan(&pending)
		if err == nil && pending == 0 {
			return
		}
		if err != nil {
			log.Printf("[flowrun] cannot verify drain: %v", err)
		}
		time.Sleep(time.Second)
		if err := s.dispatchPending(context.Background()); err != nil {
			log.Printf("[flowrun] dispatch during drain: %v", err)
		}
	}
}

// Cancellation can also enqueue a webhook via the private peer listener.
func (s *Service) WaitHooks() { s.hooks.Wait() }
