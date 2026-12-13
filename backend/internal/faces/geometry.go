package faces

import (
	"image"
	"math"
	"sort"
)

type point struct{ x, y float64 }
type detection struct {
	x, y, width, height float64
	landmarks           [5]point
	confidence          float64
}

func (e *Engine) detectedFaces(width, height int) []detection {
	var candidates []detection
	for level, stride := range strides {
		grid := detectionSize / stride
		classes := e.detectionOutputs[level].GetData()
		objects := e.detectionOutputs[level+3].GetData()
		boxes := e.detectionOutputs[level+6].GetData()
		landmarks := e.detectionOutputs[level+9].GetData()
		for i, class := range classes {
			score := math.Sqrt(float64(clampScore(class) * clampScore(objects[i])))
			if score < 0.70 {
				continue
			}

			offsets := boxes[i*4 : i*4+4]
			step := float64(stride)
			cellX, cellY := float64(i%grid), float64(i/grid)
			cx := (cellX + float64(offsets[0])) * step
			cy := (cellY + float64(offsets[1])) * step
			w := math.Exp(float64(offsets[2])) * step
			h := math.Exp(float64(offsets[3])) * step
			if cx < 0 || cy < 0 || cx >= float64(width) || cy >= float64(height) || min(w, h) < 26 {
				continue
			}
			box := detection{x: cx - w/2, y: cy - h/2, width: w, height: h, confidence: score}
			for j := range box.landmarks {
				box.landmarks[j] = point{
					x: (cellX + float64(landmarks[i*10+j*2])) * step,
					y: (cellY + float64(landmarks[i*10+j*2+1])) * step,
				}
			}
			candidates = append(candidates, box)
		}
	}

	sort.Slice(candidates, func(i, j int) bool { return candidates[i].confidence > candidates[j].confidence })
	found := make([]detection, 0, 2)
	for _, box := range candidates {
		if len(found) > 0 && overlap(found[0], box) > 0.30 {
			continue
		}
		found = append(found, box)
		if len(found) == 2 {
			break
		}
	}
	return found
}

func clampScore(value float32) float32 { return min(1, max(0, value)) }

func overlap(a, b detection) float64 {
	w := max(0, min(a.x+a.width, b.x+b.width)-max(a.x, b.x))
	h := max(0, min(a.y+a.height, b.y+b.height)-max(a.y, b.y))
	intersection := w * h
	return intersection / (a.width*a.height + b.width*b.height - intersection)
}

// SFace's reference landmarks for a 112px aligned image.
var reference = [5]point{{38.2946, 51.6963}, {73.5318, 51.5014}, {56.0252, 71.7366}, {41.5493, 92.3655}, {70.7299, 92.2041}}

func align(source image.Image, landmarks [5]point, rgb []float32) error {
	var from, to point
	for i, p := range landmarks {
		from.x += p.x / 5
		from.y += p.y / 5
		to.x += reference[i].x / 5
		to.y += reference[i].y / 5
	}
	var a, b, energy float64
	for i, p := range landmarks {
		x, y := p.x-from.x, p.y-from.y
		u, v := reference[i].x-to.x, reference[i].y-to.y
		a += x*u + y*v
		b += x*v - y*u
		energy += x*x + y*y
	}
	if energy < 1 {
		return ErrQuality
	}
	a, b = a/energy, b/energy
	det := a*a + b*b
	if det < 1e-6 || math.IsNaN(det) {
		return ErrQuality
	}
	const plane = alignedSize * alignedSize
	for y := range alignedSize {
		for x := range alignedSize {
			u, v := float64(x)-to.x, float64(y)-to.y
			sx, sy := (a*u+b*v)/det+from.x, (-b*u+a*v)/det+from.y
			r, g, b := interpolate(source, sx, sy)
			at := y*alignedSize + x
			rgb[at], rgb[at+plane], rgb[at+2*plane] = r, g, b
		}
	}
	return nil
}

func interpolate(source image.Image, x, y float64) (float32, float32, float32) {
	ix, iy := int(math.Floor(x)), int(math.Floor(y))
	dx, dy := x-float64(ix), y-float64(iy)
	offsets := [...]image.Point{{0, 0}, {1, 0}, {0, 1}, {1, 1}}
	weights := [...]float64{(1 - dx) * (1 - dy), dx * (1 - dy), (1 - dx) * dy, dx * dy}
	var red, green, blue float64
	bounds := source.Bounds()
	for i, offset := range offsets {
		p := image.Pt(ix+offset.X+bounds.Min.X, iy+offset.Y+bounds.Min.Y)
		if p.In(bounds) {
			r, g, b, _ := source.At(p.X, p.Y).RGBA()
			red += float64(r>>8) * weights[i]
			green += float64(g>>8) * weights[i]
			blue += float64(b>>8) * weights[i]
		}
	}
	return float32(red), float32(green), float32(blue)
}
