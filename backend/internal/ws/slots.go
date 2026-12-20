package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

// Keep workflow progress visible when the browser reconnects to the other
// version. Slot-specific topics avoid rebroadcast loops. Redis Pub/Sub spans
// databases, so include both database and host/port in the topic.
func (h *Hub) BridgeSlots(ctx context.Context, self, peer string) {
	topic := func(name string) string { return fmt.Sprintf("creator:workflow:%d:%s", h.rdb.RDB.Options().DB, name) }
	h.peerTopic = topic(peer)
	sub := h.rdb.RDB.Subscribe(ctx, topic(self))
	go func() {
		defer sub.Close()
		ch := sub.Channel()
		for {
			select {
			case <-ctx.Done():
				return
			case msg, ok := <-ch:
				if !ok {
					return
				}
				var e slotEvent
				if json.Unmarshal([]byte(msg.Payload), &e) == nil && e.Room != "" {
					h.broadcastRaw(e.Room, e.Data, 0)
				}
			}
		}
	}()
}

type slotEvent struct {
	Room string
	Data json.RawMessage
}

func (h *Hub) relay(room string, data []byte) {
	if h.peerTopic == "" {
		return
	}
	payload, err := json.Marshal(slotEvent{Room: room, Data: data})
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	// This is best effort like a local socket send. Run state is persisted by the executor.
	h.rdb.RDB.Publish(ctx, h.peerTopic, payload)
}
