package ws

import (
	"context"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"creator-backend/internal/redisx"
	"github.com/redis/go-redis/v9"
)

func TestSlotProgressDuringRollout(t *testing.T) {
	bin, err := exec.LookPath("redis-server")
	if err != nil {
		t.Skip("requires redis-server")
	}
	socket := filepath.Join(t.TempDir(), "w.sock")
	cmd := exec.Command(bin, "--port", "0", "--unixsocket", socket, "--appendonly", "no", "--save", "")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	db := redis.NewClient(&redis.Options{Network: "unix", Addr: socket})
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	for db.Ping(ctx).Err() != nil {
		if ctx.Err() != nil {
			t.Fatal(ctx.Err())
		}
		time.Sleep(25 * time.Millisecond)
	}
	cache := &redisx.Client{RDB: db}
	old, next := NewHub(cache), NewHub(cache)
	room := "workflow:42"
	listener := func(h *Hub) chan []byte {
		out := make(chan []byte, 4)
		h.rooms[room] = map[int64]*client{1: {id: 1, room: room, send: out}}
		return out
	}
	a, b := listener(old), listener(next)
	old.BridgeSlots(ctx, "old", "new")
	next.BridgeSlots(ctx, "new", "old")
	topic := "creator:workflow:0:new"
	for db.PubSubNumSub(ctx, topic).Val()[topic] != 1 {
		if ctx.Err() != nil {
			t.Fatal(ctx.Err())
		}
		time.Sleep(5 * time.Millisecond)
	}
	old.Broadcast(room, map[string]string{"status": "done"})
	for _, ch := range []chan []byte{a, b} {
		select {
		case msg := <-ch:
			if string(msg) != `{"status":"done"}` {
				t.Fatal(string(msg))
			}
		case <-ctx.Done():
			t.Fatal("lost workflow progress")
		}
	}
	select {
	case <-a:
		t.Fatal("looped back to original slot")
	case <-b:
		t.Fatal("duplicated on new slot")
	case <-time.After(75 * time.Millisecond):
	}
}
