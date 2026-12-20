package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"

	"github.com/gorilla/websocket"
	"github.com/redis/go-redis/v9"
)

// Rooms are keyed by the internal id ("workflow:42"); clients name them by the
// public id ("workflow:<pubid>") or, for old clients, the plain number.
var validRoomRe = regexp.MustCompile(`^(canvas|workflow):[0-9A-Za-z]{1,15}$`)

// parseRoom maps a client room name to the internal room and the public name
// echoed back in frames. ok is false for anything that is not a valid room.
func parseRoom(raw string) (internal, public string, ok bool) {
	if !validRoomRe.MatchString(raw) {
		return "", "", false
	}
	kind, idStr, _ := strings.Cut(raw, ":")
	id, valid := pubid.Parse(idStr)
	if !valid {
		return "", "", false
	}
	return fmt.Sprintf("%s:%d", kind, id), kind + ":" + pubid.Encode(id), true
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	Subprotocols:    []string{"artoday"},
	WriteBufferSize: 4096,
	CheckOrigin: func(r *http.Request) bool {
		return true
	},
}

type client struct {
	authorized func(write bool) bool
	id         int64
	userID     int64
	room       string // internal room key ("workflow:42")
	publicRoom string // room name sent to clients ("workflow:<pubid>")
	conn       *websocket.Conn
	send       chan []byte
}

// Hub manages WebSocket collaboration and real-time workflow run progress rooms.
type Hub struct {
	Authorize func(*http.Request, string) (int64, func(bool) bool)
	mu        sync.RWMutex
	rooms     map[string]map[int64]*client
	nextID    atomic.Int64
	rdb       *redisx.Client
	peerTopic string
}

func NewHub(rdb *redisx.Client) *Hub {
	return &Hub{
		rooms: make(map[string]map[int64]*client),
		rdb:   rdb,
	}
}

// Broadcast sends a JSON payload to every connected peer in a room (e.g. "workflow:42").
func (h *Hub) Broadcast(room string, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	h.broadcastRaw(room, raw, 0)
	if strings.HasPrefix(room, "workflow:") {
		h.relay(room, raw)
	}
}

func (h *Hub) broadcastRaw(room string, raw []byte, excludeClientID int64) {
	h.mu.RLock()
	// leave takes the write lock before the read loop closes a client's queue.
	// Keep the read lock for the nonblocking sends to prevent a send after close.
	defer h.mu.RUnlock()
	for id, c := range h.rooms[room] {
		if id == excludeClientID {
			continue
		}
		select {
		case c.send <- raw:
		default:
			// Slow consumer; drop frame rather than stalling executor
		}
	}
}

// StartRedisBridge drains the legacy `collab:broadcast` Redis list so external
// Python workers (if any are running) can still push WS frames into rooms.
func (h *Hub) StartRedisBridge(ctx context.Context) {
	if h.rdb == nil || h.rdb.RDB == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				for i := 0; i < 64; i++ {
					raw, err := h.rdb.RPop(ctx, "collab:broadcast")
					if err != nil {
						if err != redis.Nil {
							// Back off briefly if Redis is temporarily unreachable
						}
						break
					}
					var env struct {
						Room    string          `json:"room"`
						Payload json.RawMessage `json:"payload"`
					}
					if err := json.Unmarshal([]byte(raw), &env); err == nil && env.Room != "" && len(env.Payload) > 0 {
						h.broadcastRaw(env.Room, env.Payload, 0)
					}
				}
			}
		}
	}()
}

// ServeHTTP upgrades an HTTP request to a WebSocket room connection.
// Supports `?room=workflow:<id>` or `?room=canvas:<id>` or legacy `?canvas_id=<id>`,
// where <id> is a public id (pubid) or a legacy number.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	rawRoom := strings.TrimSpace(q.Get("room"))
	if rawRoom == "" {
		if cid := strings.TrimSpace(q.Get("canvas_id")); cid != "" {
			rawRoom = "canvas:" + cid
		}
	}
	room, publicRoom, ok := parseRoom(rawRoom)
	if !ok {
		http.Error(w, "invalid room", http.StatusBadRequest)
		return
	}
	if h.Authorize == nil {
		http.Error(w, "unauthorized", 401)
		return
	}
	uid, allowed := h.Authorize(r, room)
	if allowed == nil || !allowed(false) {
		http.Error(w, "forbidden", 403)
		return
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	c := &client{
		id:         h.nextID.Add(1),
		authorized: allowed,
		userID:     uid,
		room:       room,
		publicRoom: publicRoom,
		conn:       conn,
		send:       make(chan []byte, 128),
	}

	peers := h.join(c)
	// Send room.joined welcome frame
	welcome, _ := json.Marshal(map[string]any{
		"type":      "room.joined",
		"room":      publicRoom,
		"client_id": c.id,
		"peers":     peers,
	})
	c.send <- welcome

	// Notify other peers in room
	joinMsg, _ := json.Marshal(map[string]any{
		"type":      "peer.join",
		"client_id": c.id,
		"user_id":   pubid.Of(c.userID),
		"room":      publicRoom,
	})
	h.broadcastRaw(room, joinMsg, c.id)

	go h.writeLoop(c)
	h.readLoop(c)
}

func (h *Hub) join(c *client) []map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.rooms[c.room] == nil {
		h.rooms[c.room] = make(map[int64]*client)
	}
	h.rooms[c.room][c.id] = c
	peers := make([]map[string]any, 0, len(h.rooms[c.room]))
	for _, p := range h.rooms[c.room] {
		peers = append(peers, map[string]any{
			"client_id": p.id,
			"user_id":   pubid.Of(p.userID),
		})
	}
	return peers
}

func (h *Hub) leave(c *client) {
	h.mu.Lock()
	if peers, ok := h.rooms[c.room]; ok {
		delete(peers, c.id)
		if len(peers) == 0 {
			delete(h.rooms, c.room)
		}
	}
	h.mu.Unlock()

	leaveMsg, _ := json.Marshal(map[string]any{
		"type":      "peer.leave",
		"client_id": c.id,
		"user_id":   pubid.Of(c.userID),
		"room":      c.publicRoom,
	})
	h.broadcastRaw(c.room, leaveMsg, c.id)
}

func (h *Hub) writeLoop(c *client) {
	pingTicker := time.NewTicker(30 * time.Second)
	defer func() {
		pingTicker.Stop()
		_ = c.conn.Close()
	}()
	for {
		select {
		case msg, ok := <-c.send:
			if !c.authorized(false) {
				return
			}
			_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if !ok {
				_ = c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-pingTicker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func (h *Hub) readLoop(c *client) {
	defer func() {
		h.leave(c)
		close(c.send)
		_ = c.conn.Close()
	}()
	c.conn.SetReadLimit(2 * 1024 * 1024)
	_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
	c.conn.SetPongHandler(func(string) error {
		_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		return nil
	})

	for {
		_, raw, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure, websocket.CloseNoStatusReceived) {
				log.Printf("[ws] client %d read error: %v", c.id, err)
			}
			return
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))

		var msg map[string]any
		if err := json.Unmarshal(raw, &msg); err != nil {
			continue
		}
		t, _ := msg["type"].(string)
		switch t {
		case "ping":
			pong, _ := json.Marshal(map[string]any{"type": "pong", "ts": time.Now().UnixMilli()})
			select {
			case c.send <- pong:
			default:
			}
		case "op", "presence":
			if !c.authorized(true) {
				return
			}
			msg["from_client_id"] = c.id
			msg["from_user_id"] = pubid.Of(c.userID)
			if out, err := json.Marshal(msg); err == nil {
				h.broadcastRaw(c.room, out, c.id)
			}
		}
	}
}
