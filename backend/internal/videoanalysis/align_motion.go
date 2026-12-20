package videoanalysis

import "math"

// MotionAnchor pairs the same motion beat on two independent clocks, in
// absolute seconds from the start of the respective decoded videos.
type MotionAnchor struct {
	Source float64
	Take   float64
}

// MotionMatch reports usable timing edits and evidence of a contrary gesture.
// Opposite is a review hint, never an instruction to mirror the picture.
type MotionMatch struct {
	Anchors  []MotionAnchor
	Opposite bool
}

// Each signature stores translation and radial zoom, followed by the signed
// horizontal and vertical residual motion in each cell of a 3x3 grid. Compare
// movement, never the colour or appearance of the two actors/products.
type motionSignature [3 + 2*9]float64

// Track a textured 7x7 patch into the next thumbnail. Reject occlusions,
// flicker and ambiguous matches rather than inventing optical flow.
func patchFlow(a, b GrayFrame, x, y int) (float64, float64, bool) {
	const pixels = 49
	offset := (y-3)*a.W + x - 3
	low, high, still := 255, 0, 0
	for j := range 7 {
		for i := range 7 {
			p := offset + j*a.W + i
			v := int(a.Pix[p])
			low, high = min(low, v), max(high, v)
			still += absInt(v - int(b.Pix[p]))
		}
	}
	if high-low < 16 || still < 3*pixels {
		return 0, 0, high-low >= 16
	}
	best, second := still, still
	var u, v int
	for dy := -5; dy <= 5; dy++ {
		for dx := -5; dx <= 5; dx++ {
			delta, score := dy*a.W+dx, 0
			for j := 0; j < 7 && score < second; j++ {
				row := offset + j*a.W
				for i := range 7 {
					score += absInt(int(a.Pix[row+i]) - int(b.Pix[row+i+delta]))
				}
			}
			if score < best {
				u, v, best, second = dx, dy, score, best
			} else if score < second {
				second = score
			}
		}
	}
	return float64(u), float64(v), best <= 18*pixels && 4*best < 3*still && 10*best < 9*second
}

// The second result means the perimeter had enough reliable features
// to estimate camera flow. A zero vector alone cannot distinguish that.
func frameMotion(a, b GrayFrame) (motionSignature, bool) {
	var sig motionSignature
	if a.W < 32 || a.H < 32 || a.W != b.W || a.H != b.H ||
		a.W > MaxDimension || a.H > MaxDimension || a.W*a.H != len(a.Pix) || len(a.Pix) != len(b.Pix) {
		return sig, false
	}
	type block struct {
		x, y, u, v float64
		cell       int
	}
	blocks := make([]block, 0, 81)
	xs, ys := make([]float64, 0, 32), make([]float64, 0, 32)
	for j := range 9 {
		for i := range 9 {
			x, y := 8+i*(a.W-17)/8, 8+j*(a.H-17)/8
			u, v, ok := patchFlow(a, b, x, y)
			if !ok {
				continue
			}
			bx, by := float64(i-4)/4, float64(j-4)/4
			blocks = append(blocks, block{bx, by, u, v, 3*(j/3) + i/3})
			if math.Abs(bx) == 1 || math.Abs(by) == 1 {
				xs, ys = append(xs, u), append(ys, v)
			}
		}
	}
	// Estimate camera travel from the perimeter, where a hand, face or
	// other foreground action is least likely to dominate the median.
	var dx, dy, zoom float64
	if len(xs) >= 10 {
		dx, dy = medianFloat(xs), medianFloat(ys)
		radial := make([]float64, 0, 32)
		for _, p := range blocks {
			if math.Abs(p.x) == 1 || math.Abs(p.y) == 1 {
				radial = append(radial, ((p.u-dx)*p.x+(p.v-dy)*p.y)/(p.x*p.x+p.y*p.y))
			}
		}
		zoom = medianFloat(radial)
	}
	sig[0], sig[1], sig[2] = dx, dy, zoom
	for _, p := range blocks {
		sig[3+p.cell*2] += (p.u - dx - zoom*p.x) / 9
		sig[4+p.cell*2] += (p.v - dy - zoom*p.y) / 9
	}
	return sig, len(xs) >= 10
}

type motionBeat struct {
	time float64
	sig  motionSignature
}

func shotMotion(track *FrameTrack, s Shot) []motionBeat {
	if track == nil || !(track.FPS >= 10 && track.FPS <= 60) ||
		!(s.Start >= 0 && s.End-s.Start >= .8 && s.End-s.Start <= 16 && s.End <= float64(len(track.Thumbs)+1)/track.FPS) {
		return nil
	}
	first := int(math.Round(s.Start*track.FPS)) + 1 // Never compare across cuts.
	end := min(len(track.Thumbs), int(math.Round(s.End*track.FPS)))
	flow := make([]motionSignature, end-first)
	energy := make([]float64, len(flow))
	for i := range flow {
		flow[i], _ = frameMotion(track.Thumbs[first+i-1], track.Thumbs[first+i])
		for _, v := range flow[i] {
			energy[i] += v * v
		}
		energy[i] = math.Sqrt(energy[i])
	}
	var beats []motionBeat
	r := int(math.Round(.10 * track.FPS))
	for _, t := range peakTimes(energy, float64(first)/track.FPS, track.FPS, .4) {
		i := int(math.Round(t*track.FPS)) - first
		if i < r || i+r >= len(flow) {
			continue
		}
		var beat motionBeat
		beat.time = t
		for _, f := range flow[i-r : i+r+1] {
			for k, v := range f {
				beat.sig[k] += v
			}
		}
		var strength float64
		for _, v := range beat.sig {
			strength += v * v
		}
		strength = math.Sqrt(strength)
		if strength < 0.24*float64(2*r+1) {
			continue // Tiny displacement or direction cancels across a flash.
		}
		for j := range beat.sig {
			beat.sig[j] /= strength
		}
		beats = append(beats, beat)
	}
	return beats
}

func (sig motionSignature) similarity(other motionSignature) float64 {
	var dot float64
	for k, v := range sig {
		dot += v * other[k]
	}
	return dot
}

// A signed share of the displacement energy. A camera sweep, centred actor
// or balanced movement on both sides should not trigger a side warning.
func (sig motionSignature) side() float64 {
	var share float64
	for i := 3; i < len(sig); i += 2 {
		col := (i-3)/2%3 - 1
		share += float64(col) * (sig[i]*sig[i] + sig[i+1]*sig[i+1])
	}
	return share
}

// InspectMotion compares one pair of corresponding shots. Only add interior
// anchors where the flow agrees in direction and location. Keep each resulting
// piece within 0.8–1.25 times the linear shot rate, including both ends.
func InspectMotion(source, take *FrameTrack, src, dst Shot) MotionMatch {
	var match MotionMatch
	a := shotMotion(source, src)
	if len(a) == 0 {
		return match
	}
	b := shotMotion(take, dst)
	if len(b) == 0 {
		return match
	}
	// A lone clear action may occur on the wrong side even when the hand
	// travels in the same vertical direction. Multiple independent events
	// make this ambiguous, so avoid flagging them as reversed.
	if len(a) == 1 && len(b) == 1 {
		p, q := a[0].sig, b[0].sig
		x, y := p.side(), q.side()
		if p.similarity(q) < -.86 || (min(x, y) < -.58 && max(x, y) > .58) {
			match.Opposite = true
			return match
		}
	}
	rate := (dst.End - dst.Start) / (src.End - src.Start)
	safe := func(ds, dt float64) bool {
		return ds >= .35 && dt >= .35 && dt >= .8*ds*rate && dt <= 1.25*ds*rate
	}
	from := MotionAnchor{src.Start, dst.Start}
	for _, p := range a {
		expected := dst.Start + (p.time-src.Start)*rate
		var best, runnerUp, target float64
		for _, q := range b {
			if math.Abs(expected-q.time) > .4 {
				continue
			}
			cosine := p.sig.similarity(q.sig)
			if cosine > best {
				best, runnerUp, target = cosine, best, q.time
			} else {
				runnerUp = max(runnerUp, cosine)
			}
		}
		if best < .83 || best-runnerUp < .10 || math.Abs(target-expected) <= 1/take.FPS ||
			!safe(p.time-from.Source, target-from.Take) || !safe(src.End-p.time, dst.End-target) {
			continue
		}
		from = MotionAnchor{p.time, target}
		match.Anchors = append(match.Anchors, from)
		if len(match.Anchors) == 3 {
			break
		}
	}
	return match
}
