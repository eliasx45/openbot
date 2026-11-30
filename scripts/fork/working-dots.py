# Fork (docs/fork/FEATURES.md, "Sidebar updates cost near zero while bots stream"): renders the sidebar's
# working dots, three plush balls hopping, into one looping animated WebP. The keyframes, timing, delays
# and transform origin below are the former CSS animation `agent-row-ball-hop` (sidebar-working-badge.css).
# The compositor plays an animated image, so the dots no longer restyle the page on every frame.
#   python3 scripts/fork/working-dots.py packages/ui/src/assets/plush packages/ui/src/assets/plush/working-dots.webp
import sys
from PIL import Image

src, out = sys.argv[1], sys.argv[2]
SCALE = 4             # image px per CSS px (2x screens, zoom up to 200%)
SS = 4                # supersampling
PERIOD = 960          # ms
FRAME = 16            # ms per frame (60 frames)
DELAYS = [0, 130, 260]
COLORS = ["lilac", "mint", "pink"]
DOT, GAP = 7, 1
PAD_X, PAD_TOP = 1, 3           # room for the squash (x 1.1) and the hop (-1.75 px, y 1.06)
W, H = 3 * DOT + 2 * GAP + 2 * PAD_X, DOT + PAD_TOP

def bezier(x1, y1, x2, y2):
    def sample(t, a, b): return 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3
    def ease(x):
        lo, hi = 0.0, 1.0
        for _ in range(60):
            mid = (lo + hi) / 2
            if sample(mid, x1, x2) < x: lo = mid
            else: hi = mid
        return sample((lo + hi) / 2, y1, y2)
    return ease
EASE = bezier(0.5, 0, 0.5, 1)

# Property keyframes, as CSS resolves them (only the keyframes that name the property).
TRANSLATE = [(0, 0.0), (0.26, -1.75), (0.44, 0.0), (0.62, 0.0), (1, 0.0)]
SCALE_KF = [(0, (1, 1)), (0.08, (1.1, 0.9)), (0.26, (0.94, 1.06)), (0.44, (1.08, 0.92)), (0.54, (0.98, 1.02)), (0.62, (1, 1)), (1, (1, 1))]

def at(frames, p):
    for (a, va), (b, vb) in zip(frames, frames[1:]):
        if a <= p <= b:
            k = EASE((p - a) / (b - a)) if b > a else 1
            if isinstance(va, tuple): return tuple(x + (y - x) * k for x, y in zip(va, vb))
            return va + (vb - va) * k
    return frames[-1][1]

balls = [Image.open(f"{src}/ball-{c}.webp").convert("RGBA") for c in COLORS]
R = SCALE * SS
frames = []
for n in range(PERIOD // FRAME):
    t = n * FRAME
    canvas = Image.new("RGBA", (W * R, H * R), (0, 0, 0, 0))
    for k, ball in enumerate(balls):
        p = ((t - DELAYS[k]) % PERIOD) / PERIOD
        ty = at(TRANSLATE, p)
        sx, sy = at(SCALE_KF, p)
        # background: contain in a 7x7 box (bottom of the box = transform origin y).
        bw, bh = DOT, DOT * ball.height / ball.width
        left = PAD_X + k * (DOT + GAP)
        cx, base = left + DOT / 2, H
        top = PAD_TOP + (DOT - bh) / 2
        w, h = bw * sx, bh * sy
        x0 = cx - w / 2
        y0 = base + (top - base) * sy + ty
        img = ball.resize((max(1, round(w * R)), max(1, round(h * R))), Image.LANCZOS)
        canvas.alpha_composite(img, (round(x0 * R), round(y0 * R)))
    frames.append(canvas.resize((W * SCALE, H * SCALE), Image.LANCZOS))
frames[0].save(out, save_all=True, append_images=frames[1:], duration=FRAME, loop=0, lossless=False, quality=85, method=6, minimize_size=True)
print(out, len(frames), "frames", f"{W}x{H} css px")
