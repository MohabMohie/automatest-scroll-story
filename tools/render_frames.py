#!/usr/bin/env python3
"""Procedural renderer for the Automatest scroll story (slice 2).

Deterministic (seeded) flat-2D frames in the Automatest palette, drawn with Pillow at 3x
supersampling and downsampled (anti-aliased). No AI, no text in frames, exact node counts:

  K0 18 grey scattered | K1 18 grey, 3 groups | K2 18 blue pyramid (9/6/3)
  K3 + 6 amber (ticks) | K4 pyramid shrinks, 5 red pipeline | K5 ring of 9 (3 blue/3 amber/3 red) + gear
  K6 ring recoloured 4 amber / 4 blue / 1 red (course phases) | K7 ring 8 blue + 1 red on top, bottom 35% empty

Beat n animates K(n-1) -> K(n). 7 beats. Frames: desktop 24/beat (168), mobile 16/beat (112).
Usage: python3 tools/render_frames.py [desktop|mobile ...]
"""
import json, math, pathlib, random, sys
from multiprocessing import Pool
from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "frames"
SS = 3
WASH = (242, 247, 252); MIST = (231, 231, 231); GREY = (71, 71, 71)
BLUE = (0, 96, 168); RED = (175, 5, 5); AMBER = (255, 181, 71); NAVY = (0, 38, 63)
DIM = (170, 182, 194)  # tint used only for the un-automated "scattered" nodes
PALETTE = dict(wash=WASH, mist=MIST, grey=GREY, blue=BLUE, red=RED, amber=AMBER, navy=NAVY, dim=DIM)
BEATS = 7

SETS = {
    # box = subject safe area (fractions of the frame). cover-crop safe for 16:9..21:9 (desktop) and 9:16..9:21 (mobile)
    "desktop": dict(W=1280, H=720, fpb=24, box=(0.39, 0.13, 0.935, 0.87), dfrac=1 / 12.4, gapf=2.3, rnode=0.38, ringf=0.40, qual=76),
    "mobile": dict(W=540, H=960, fpb=16, box=(0.10, 0.14, 0.90, 0.60), dfrac=1 / 12.4, gapf=3.0, rnode=0.40, ringf=0.40, qual=76),
}


def clamp(x, a=0.0, b=1.0): return max(a, min(b, x))
def ease(x):
    x = clamp(x)
    return 0.5 - 0.5 * math.cos(math.pi * x)   # sine in-out: gentler than cubic, motion spreads over the whole beat
def lerp(a, b, t): return a + (b - a) * t
def mix(c1, c2, t): return tuple(int(round(lerp(a, b, t))) for a, b in zip(c1, c2))


# ---------------------------------------------------------------- keyframes
def build_states(cfg):
    W, H = cfg["W"], cfg["H"]
    bl, bt, br, bb = cfg["box"][0] * W, cfg["box"][1] * H, cfg["box"][2] * W, cfg["box"][3] * H
    bw, bh = br - bl, bb - bt
    bcx, bcy = (bl + br) / 2, (bt + bb) / 2
    d = bw * cfg["dfrac"]; gap = d * cfg["gapf"]; r0 = d * cfg["rnode"]
    mob = W < H
    lw = 3.0 if mob else 4.0  # thin line width at 1x
    rnd = random.Random(1337)

    ids_g = [f"g{i}" for i in range(18)]; ids_a = [f"a{i}" for i in range(6)]; ids_r = [f"r{i}" for i in range(5)]
    allids = ids_g + ids_a + ids_r

    def N(x, y, r, col, a=1.0, tick=0.0, hole=0.42, pol=None, dly=0.0):
        return dict(x=x, y=y, r=r, col=col, a=a, tick=tick, hole=hole, pol=pol, dly=dly)

    # ---- K0: 18 scattered grey nodes (min spacing), x-sorted so ids follow x order
    pts = []
    while len(pts) < 18:
        p = (rnd.uniform(bl + 1.5 * r0, br - 1.5 * r0), rnd.uniform(bt + 1.5 * r0, bb - 1.5 * r0))
        if all(math.hypot(p[0] - q[0], p[1] - q[1]) > 2.6 * r0 for q in pts):
            pts.append(p)
    pts.sort()
    # ---- K1: three loose groups of six
    cents = ([(bl + .20 * bw, bt + .30 * bh), (bl + .50 * bw, bt + .72 * bh), (bl + .80 * bw, bt + .28 * bh)] if not mob
             else [(bl + .28 * bw, bt + .22 * bh), (bl + .72 * bw, bt + .50 * bh), (bl + .32 * bw, bt + .80 * bh)])
    k1 = []
    for c in range(3):
        for j in range(6):
            ang = j * math.pi / 3 + rnd.uniform(-.25, .25) + c
            rad = rnd.uniform(1.5, 2.3) * d * (0.85 if mob else 1.0)
            k1.append((cents[c][0] + rad * math.cos(ang), cents[c][1] + rad * math.sin(ang) * .85))
    # ---- K2: pyramid 9/6/3 centred in the box
    pcx, pcy = bcx, bcy
    slots = []
    for k in range(9): slots.append((pcx + (k - 4) * d, pcy + gap, "b", k))
    for k in range(6): slots.append((pcx + (k - 2.5) * d, pcy, "m", k))
    for k in range(3): slots.append((pcx + (k - 1) * d, pcy - gap, "t", k))
    order = sorted(range(18), key=lambda i: (round(slots[i][0]), slots[i][1]))
    pyr = {}   # g id -> slot
    for gi, si in enumerate(order): pyr[ids_g[gi]] = slots[si]
    row_of = {}
    for gid, s in pyr.items(): row_of[(s[2], s[3])] = gid
    pedges = []
    for k in range(8): pedges.append((row_of[("b", k)], row_of[("b", k + 1)]))
    for k in range(5): pedges.append((row_of[("m", k)], row_of[("m", k + 1)]))
    for k in range(2): pedges.append((row_of[("t", k)], row_of[("t", k + 1)]))
    for k in range(6):
        pedges += [(row_of[("m", k)], row_of[("b", k + 1)]), (row_of[("m", k)], row_of[("b", k + 2)])]
    for k in range(3):
        pedges += [(row_of[("t", k)], row_of[("m", k + 1)]), (row_of[("t", k)], row_of[("m", k + 2)])]
    # ---- K3: six amber attached to outer tier ends
    ra = r0 * 1.3
    amb = {}
    tiers = [("b", 9, pcy + gap), ("m", 6, pcy), ("t", 3, pcy - gap)]
    for ti, (tn, cnt, ty) in enumerate(tiers):
        half = (cnt - 1) / 2
        amb[f"a{ti}"] = (pcx - half * d - 1.55 * d, ty, ("L", tn))
        amb[f"a{ti + 3}"] = (pcx + half * d + 1.55 * d, ty, ("R", tn))
    aedges = [(f"a{ti}", row_of[(tn, 0)]) for ti, (tn, _, _) in enumerate(tiers) for tn in [tn]]
    aedges += [(f"a{ti + 3}", row_of[(tn, cnt - 1)]) for ti, (tn, cnt, _) in enumerate(tiers)]
    # ---- K4: group shrinks, pipeline of 5 red
    s4 = 0.58 if not mob else 0.70      # group keeps >= 55 % of its beat-3 width (QC-checked)
    g4c = (bl + 0.305 * bw, bcy) if not mob else (bcx, bt + 0.24 * bh)
    def shr(x, y): return (g4c[0] + (x - pcx) * s4, g4c[1] + (y - pcy) * s4)
    if not mob:   # first red node sits on the mid-tier row, straight right of the group's right amber node (a4): one horizontal link
        pipe = [(bl + (0.655 + 0.077 * i) * bw, bcy) for i in range(5)]
    else:         # first red node directly below the group's left amber node (a0): one vertical link; pipeline symmetric about the centre
        x0 = shr(*amb["a0"][:2])[0]; sp = (bcx - x0) / 2
        pipe = [(x0 + sp * i, bt + 0.66 * bh) for i in range(5)]
    rr = r0 * (0.80 if not mob else 1.1)
    # ---- K5..K7 ring
    R5 = cfg["ringf"] * min(bw, bh) * (1.0 if not mob else 1.0)
    rcx5, rcy5 = bcx, bcy
    rn = R5 * 0.125
    R7 = R5 * (0.60 if not mob else 0.70)
    rcx7, rcy7 = bcx, (0.37 * H if not mob else 0.33 * H)
    # ring colours by index k (k=0 at angle ang0)
    c5 = [RED, AMBER, AMBER, AMBER, BLUE, BLUE, BLUE, RED, RED]
    c6 = [RED, AMBER, AMBER, AMBER, AMBER, BLUE, BLUE, BLUE, BLUE]
    c7 = [RED] + [BLUE] * 8
    ang5 = 90.0; ang7 = 270.0
    def ringpos(k, cx, cy, R, ang0):
        a = math.radians(ang0 + k * 40.0)
        return cx + R * math.cos(a), cy + R * math.sin(a)
    # assign existing nodes to ring slots by colour, nearest first
    pos4 = {}
    for gid in ids_g: pos4[gid] = shr(pyr[gid][0], pyr[gid][1])
    for aid in ids_a: pos4[aid] = shr(amb[aid][0], amb[aid][1])
    for i, rid in enumerate(ids_r): pos4[rid] = pipe[i]
    colof = {**{g: BLUE for g in ids_g}, **{a: AMBER for a in ids_a}, **{r: RED for r in ids_r}}
    slotpos = [ringpos(k, rcx5, rcy5, R5, ang5) for k in range(9)]
    ring_of = {}   # node id -> ring idx
    used = set()
    for col in (RED, AMBER, BLUE):
        want = [k for k in range(9) if c5[k] == col]
        cand = [i for i in allids if colof[i] == col]
        pairs = sorted(((math.hypot(pos4[i][0] - slotpos[k][0], pos4[i][1] - slotpos[k][1]), i, k) for i in cand for k in want))
        done_k = set()
        for dist, i, k in pairs:
            if i in ring_of or k in done_k: continue
            ring_of[i] = k; done_k.add(k)
            if len(done_k) == len(want): break
    ring_id = {k: i for i, k in ring_of.items()}
    def nearest_slot(p): return min(range(9), key=lambda k: math.hypot(p[0] - slotpos[k][0], p[1] - slotpos[k][1]))

    K = [dict(nodes={}, edges={}, hub=None, dash=0.0) for _ in range(8)]
    hubc5 = (rcx5, rcy5)
    # ---- fill K0..K4 for all ids
    off_l, off_r = -0.08 * W, 1.08 * W
    for i, gid in enumerate(ids_g):
        K[0]["nodes"][gid] = N(*pts[i], r0, DIM)
        K[1]["nodes"][gid] = N(*k1[i], r0, DIM)
        sx, sy, _, _ = pyr[gid]
        K[2]["nodes"][gid] = N(sx, sy, r0, BLUE)
        K[3]["nodes"][gid] = N(sx, sy, r0, BLUE)
        K[4]["nodes"][gid] = N(*shr(sx, sy), r0 * s4 * 1.0, BLUE)
    for j, aid in enumerate(ids_a):
        ax, ay, (side, tn) = amb[aid]
        half = {"b": 4, "m": 2.5, "t": 1}[tn]
        ox = pcx + (-half if side == "L" else half) * d     # emerges from the end node of its tier, then slides outward
        for kk in range(0, 3): K[kk]["nodes"][aid] = N(ox, ay, ra * 0.6, AMBER, a=0.0, hole=0.58)
        K[3]["nodes"][aid] = N(ax, ay, ra, AMBER, tick=1.0, hole=0.58, dly=0.05 * j)
        K[4]["nodes"][aid] = N(*shr(ax, ay), ra * s4 * 1.0, AMBER, tick=1.0, hole=0.58)
    for i, rid in enumerate(ids_r):
        for kk in range(0, 4): K[kk]["nodes"][rid] = N(pipe[i][0], pipe[i][1], rr * 0.4, RED, a=0.0)
        K[4]["nodes"][rid] = N(pipe[i][0], pipe[i][1], rr, RED, dly=0.13 * i)
    # ---- K5..K7 ring + merge
    cols = {5: c5, 6: c6, 7: c7}
    for nid in allids:
        for kk, (cx, cy, R, ang0) in ((5, (rcx5, rcy5, R5, ang5)), (6, (rcx5, rcy5, R5, ang5)), (7, (rcx7, rcy7, R7, ang7))):
            if nid in ring_of:
                k = ring_of[nid]; x, y = ringpos(k, cx, cy, R, ang0)
                rrn = rn if kk != 7 else rn * 0.78
                K[kk]["nodes"][nid] = N(x, y, rrn, cols[kk][k], pol=(cx, cy, R, ang0 + k * 40.0))
            else:
                if kk == 5:
                    sl = nearest_slot(pos4[nid]); x, y = slotpos[sl]
                    K[kk]["nodes"][nid] = N(x, y, rn * 0.9, colof[nid], a=0.0)
                else:
                    K[kk]["nodes"][nid] = dict(K[5]["nodes"][nid])
    # ring nodes keep tick off (tick=0) - amber ring nodes lose the tick as they join the ring
    # ---- edges
    def E(p, w, col, arrow=False): return dict(p=p, w=w, col=col, arrow=arrow)
    thin = mix(GREY, WASH, 0.30)
    for kk in range(8): K[kk]["edges"] = {}
    for kk in (2, 3):
        for a, b in pedges: K[kk]["edges"][(a, b)] = E(1.0, lw, thin)
    K[4]["edges"] = {}
    for a, b in pedges: K[4]["edges"][(a, b)] = E(1.0, lw * 0.8, thin)
    for a, b in aedges:
        K[3]["edges"][(a, b)] = E(1.0, lw * 1.1, thin)
        K[4]["edges"][(a, b)] = E(1.0, lw * 1.1, thin)
    for i in range(4): K[4]["edges"][(ids_r[i], ids_r[i + 1])] = E(1.0, lw * 1.2, thin, arrow=True)
    K[4]["edges"][("a4" if not mob else "a0", "r0")] = E(1.0, lw * 1.2, thin)   # first red node joined to the pyramid group
    ring_edges_5 = {}
    for k in range(9):
        a, b = ring_id[k], ring_id[(k + 1) % 9]
        ring_edges_5[(a, b)] = E(1.0, lw * 1.3, thin)
    for k in (0, 3, 6): ring_edges_5[("hub", ring_id[k])] = E(1.0, lw * 0.9, mix(GREY, WASH, 0.55))
    K[5]["edges"] = ring_edges_5
    for kk, cl in ((6, c6), (7, c7)):
        ed = {}
        for k in range(9):
            a, b = ring_id[k], ring_id[(k + 1) % 9]
            same = cl[k] == cl[(k + 1) % 9]
            ed[(a, b)] = E(1.0, lw * (2.4 if same else 1.3), cl[k] if same else thin)
        for k in (0, 3, 6): ed[("hub", ring_id[k])] = E(1.0, lw * 0.9, mix(GREY, WASH, 0.55))
        K[kk]["edges"] = ed
    # ---- hub gear
    for kk in range(5): K[kk]["hub"] = dict(cx=rcx5, cy=rcy5, r=0.0)
    K[5]["hub"] = dict(cx=rcx5, cy=rcy5, r=R5 * 0.34); K[6]["hub"] = dict(K[5]["hub"])
    K[7]["hub"] = dict(cx=rcx7, cy=rcy7, r=R7 * 0.34)
    K[0]["dash"] = 1.0; K[1]["dash"] = 0.0
    meta = dict(box=(bl, bt, br, bb), pipe=pipe, ring_id=ring_id, R5=R5, rn=rn, d=d, r0=r0, lw=lw,
                dashes=[((bl + .06 * bw, bt + .10 * bh), (bl + .22 * bw, bt + .20 * bh)),
                        ((bl + .62 * bw, bt + .52 * bh), (bl + .78 * bw, bt + .46 * bh)),
                        ((bl + .30 * bw, bt + .90 * bh), (bl + .44 * bw, bt + .84 * bh)),
                        ((bl + .84 * bw, bt + .90 * bh), (bl + .96 * bw, bt + .76 * bh))])
    return K, meta


# ---------------------------------------------------------------- drawing
def circle(d, x, y, r, fill, S):
    d.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], fill=fill)

def rline(d, p0, p1, w, fill, S):
    d.line([p0[0] * S, p0[1] * S, p1[0] * S, p1[1] * S], fill=fill, width=max(1, int(round(w * S))))
    circle(d, p0[0], p0[1], w / 2, fill, S); circle(d, p1[0], p1[1], w / 2, fill, S)

def gear(d, cx, cy, r, teeth, fill, hole, rot, S):
    if r <= 0.5: return
    pts = []
    inner, outer = r * 0.80, r
    for t in range(teeth):
        base = rot + t * 2 * math.pi / teeth
        step = 2 * math.pi / teeth
        for off, rad in ((0.0, inner), (0.12, inner), (0.22, outer), (0.50, outer), (0.60, inner)):
            a = base + off * step * 1.0
            pts.append(((cx + rad * math.cos(a)) * S, (cy + rad * math.sin(a)) * S))
        # tooth shape uses fractions of one pitch: valley .0-.12, rise to tooth .22-.50, fall .60
    d.polygon(pts, fill=fill)
    circle(d, cx, cy, r * hole, WASH, S)

def check(d, x, y, r, col, a, S):
    if a <= 0.01: return
    c = mix(WASH, col, a)
    p = [(x - 0.55 * r, y + 0.02 * r), (x - 0.12 * r, y + 0.42 * r), (x + 0.58 * r, y - 0.40 * r)]
    w = max(2.0, r * 0.22)
    rline(d, p[0], p[1], w, c, S); rline(d, p[1], p[2], w, c, S)

def chevron(d, a, b, size, col, S):
    mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    ang = math.atan2(b[1] - a[1], b[0] - a[0])
    tip = (mx + size * 0.5 * math.cos(ang), my + size * 0.5 * math.sin(ang))
    for s in (-1, 1):
        back = (mx - size * 0.5 * math.cos(ang) + s * size * 0.75 * math.cos(ang + math.pi / 2),
                my - size * 0.5 * math.sin(ang) + s * size * 0.75 * math.sin(ang + math.pi / 2))
        rline(d, back, tip, max(2.0, size * 0.28), col, S)

CW = {1: (0.38, 0.47), 5: (0.45, 0.54), 6: (0.12, 0.22)}   # per beat: tt window in which a brand-colour change happens (snap, <= 2 frames)
CW_DEFAULT = (0.40, 0.49)
GROW0 = {2: 0.30, 3: 0.40, 4: 0.72}   # tt at which new connection lines start to grow (default 0.70: lines appear after the nodes have nearly arrived, no dangling stubs mid-flight)
def snapmix(ca, cb, tt, b):
    """colour change = snap inside a narrow window (never a long blend through off-palette hues)"""
    if ca == cb: return ca
    w0, w1 = CW.get(b, CW_DEFAULT)
    return mix(ca, cb, clamp((tt - w0) / (w1 - w0)))

def node_state(A, B, t_g, tt, dmax, b=0, nid=''):
    """interpolate one node between two keyframe states"""
    dl = B["dly"]
    te = ease((tt - dl) / max(1e-6, 1 - dmax))
    if A["pol"] and B["pol"]:
        cx = lerp(A["pol"][0], B["pol"][0], te); cy = lerp(A["pol"][1], B["pol"][1], te)
        R = lerp(A["pol"][2], B["pol"][2], te); ang = math.radians(lerp(A["pol"][3], B["pol"][3], te))
        x, y = cx + R * math.cos(ang), cy + R * math.sin(ang)
    else:
        x, y = lerp(A["x"], B["x"], te), lerp(A["y"], B["y"], te)
    # brand colours switch with a small pulse instead of blending (amber->blue would pass through a muddy olive)
    step = A["col"] != B["col"]
    col = snapmix(A["col"], B["col"], tt, b)
    w0, w1 = CW.get(b, CW_DEFAULT)
    pulse = 1 + 0.22 * math.sin(math.pi * clamp((tt - (w0 - 0.07)) / ((w1 - w0) + 0.14))) if step else 1.0
    # fade in/out fast (a washed-out half-visible node for many frames reads as a stray ghost, QC-checked);
    # the red pipeline (beat 4) starts to appear only once the pyramid has settled into its smaller size
    if b == 3 and nid.startswith("r") and A["a"] < B["a"]:
        alpha = clamp((tt - 0.18 - B["dly"]) / 0.25)
    else:
        alpha = lerp(A["a"], B["a"], clamp(te * 3.5))
    return dict(x=x, y=y, r=lerp(A["r"], B["r"], te) * pulse, col=col, a=alpha, 
                tick=lerp(A["tick"], B["tick"], te), hole=lerp(A["hole"], B["hole"], te), te=te)

def render(args):
    name, cfg, K, meta, f, F = args
    W, H, fpb = cfg["W"], cfg["H"], cfg["fpb"]
    b = min(f // fpb, BEATS - 1); i = f - b * fpb
    t = i / fpb if b < BEATS - 1 else i / (fpb - 1)
    A, B = K[b], K[b + 1]
    S = SS
    img = Image.new("RGB", (W * S, H * S), WASH)
    d = ImageDraw.Draw(img)
    gtime = f / (F - 1)
    m = min(W, H)
    # slow background gears (logo motif), opposite directions
    gear(d, 0.10 * W * S / S, 0.90 * H, 0.24 * m, 10, MIST, 0.46, gtime * 1.1, S) if False else None
    gear(d, 0.08 * W, 0.92 * H, 0.26 * m, 10, MIST, 0.46, gtime * 2.2, S)
    gear(d, 0.93 * W, 0.08 * H, 0.17 * m, 8, MIST, 0.46, -gtime * 3.0, S)
    # window: hold the first/last 6 % of each beat so keyframes are still on screen
    tt = clamp((t - 0.06) / 0.88) if b < BEATS - 1 else clamp(t / 0.55)   # last beat: motion first, then hold so the CTA card never overlaps a moving ring
    dmax = max(n["dly"] for n in B["nodes"].values())
    # dashes (beat 1)
    dash_a = lerp(A["dash"], B["dash"], ease(tt))
    if dash_a > 0.01:
        c = mix(WASH, DIM, 0.55 * dash_a)
        for (p, q) in meta["dashes"]:
            L = math.hypot(q[0] - p[0], q[1] - p[1]); n = max(1, int(L / 14))
            for s in range(0, n, 2):
                u0, u1 = s / n, min(1, (s + 1) / n)
                rline(d, (lerp(p[0], q[0], u0), lerp(p[1], q[1], u0)), (lerp(p[0], q[0], u1), lerp(p[1], q[1], u1)), 3.0, c, S)
    # nodes
    ns = {}
    arrive = {}
    for nid in A["nodes"]:
        ns[nid] = node_state(A["nodes"][nid], B["nodes"][nid], t, tt, dmax, b, nid)
    # beat-3 pulse as amber nodes arrive
    if b == 2:
        for nid in ns:
            if nid.startswith("a"):
                j = int(nid[1:]); u = clamp((tt - 0.70 - 0.03 * j) / 0.22)
                ns[nid]["r"] *= 1 + 0.18 * math.sin(math.pi * u)
    # hub
    hu = ease(clamp((tt - 0.5) / 0.5)) if b == 4 else ease(tt)   # hub gear only grows once the ring nodes have arrived (no stray dot mid-beat)
    hub = dict(cx=lerp(A["hub"]["cx"], B["hub"]["cx"], ease(tt)), cy=lerp(A["hub"]["cy"], B["hub"]["cy"], ease(tt)), r=lerp(A["hub"]["r"], B["hub"]["r"], hu))
    # edges
    dbg = []
    keys = list(dict.fromkeys(list(A["edges"].keys()) + list(B["edges"].keys())))
    for (a, c) in keys:
        ea, eb = A["edges"].get((a, c)), B["edges"].get((a, c))
        base = ea or eb
        pa = ea["p"] if ea else 0.0; pb = eb["p"] if eb else 0.0
        if pb >= pa: p = lerp(pa, pb, ease(clamp((tt - GROW0.get(b, 0.70)) / (1 - GROW0.get(b, 0.70)))))
        else: p = pa      # leaving connections fade out in place (no shrinking sticks dangling from nodes)
        fade = 1.0 - ease(clamp(tt / 0.30)) if pb < pa else 1.0
        if p <= 0.003 or fade <= 0.04: continue
        w = lerp((ea or eb)["w"], (eb or ea)["w"], ease(tt)); ca, cb = (ea or eb)["col"], (eb or ea)["col"]; col = snapmix(ca, cb, tt, b)
        if a == "hub":
            n2 = ns[c]; ang = math.atan2(n2["y"] - hub["cy"], n2["x"] - hub["cx"])
            p0 = (hub["cx"] + hub["r"] * 0.9 * math.cos(ang), hub["cy"] + hub["r"] * 0.9 * math.sin(ang))
        else:
            p0 = (ns[a]["x"], ns[a]["y"])
        if c == "hub": continue
        p1 = (ns[c]["x"], ns[c]["y"])
        tip = (lerp(p0[0], p1[0], p), lerp(p0[1], p1[1], p))
        # fade edges whose endpoints are fading
        al = min(ns[a]["a"] if a != "hub" else 1.0, ns[c]["a"]) * fade
        vis = min(math.hypot(tip[0] - p0[0], tip[1] - p0[1]), math.hypot(p1[0] - p0[0], p1[1] - p0[1]) - ns[c]["r"]) - (ns[a]["r"] if a != "hub" else 0.0)
        if (p < 0.999 and 0 < vis < max(1.5 * w, 3.0)) or (p >= 0.999 and a != "hub" and vis < 3.0): continue      # no sub-3px line fragments: nodes that nearly touch simply touch
        rline(d, p0, tip, w, mix(WASH, col, clamp(al)), S)
        dbg.append([a, c, round(p, 4), round(al, 3), round(math.hypot(p1[0] - p0[0], p1[1] - p0[1]), 2),
                    round(ns[a]["r"] if a != "hub" else hub["r"], 2), round(ns[c]["r"], 2), round(w, 2), bool(base["arrow"])])
        if base["arrow"] and p > 0.97:
            chevron(d, p0, p1, meta["lw"] * 3.0, GREY, S)
    # nodes on top
    for nid, n in ns.items():
        if n["a"] <= 0.01: continue
        col = mix(WASH, n["col"], clamp(n["a"]))
        circle(d, n["x"], n["y"], n["r"], col, S)
        circle(d, n["x"], n["y"], n["r"] * n["hole"], WASH, S)
        if n["tick"] > 0.01: check(d, n["x"], n["y"], n["r"] * n["hole"] * 1.55, GREY, n["tick"] * clamp(n["a"]), S)
    # hub gear
    gear(d, hub["cx"], hub["cy"], hub["r"], 8, GREY, 0.40, gtime * 5.2, S)
    # CI/CD pulse (beat 4)
    if b == 3:
        u = clamp((tt - 0.58) / 0.36)
        if 0 < u < 1:
            pr = [(ns[f"r{k}"]["x"], ns[f"r{k}"]["y"]) for k in range(5)]
            seg = u * 4; k = min(3, int(seg)); v = ease(seg - k) if False else (seg - k)
            px, py = lerp(pr[k][0], pr[k + 1][0], v), lerp(pr[k][1], pr[k + 1][1], v)
            al = min(1.0, u / 0.08, (1 - u) / 0.08)
            circle(d, px, py, meta["r0"] * 0.55, mix(WASH, AMBER, al), S)
    img = img.resize((W, H), Image.BOX)
    return f, img, dbg


def save(name, cfg, f, img):
    od = OUT / name; od.mkdir(parents=True, exist_ok=True)
    img.save(od / f"{f:03d}.webp", "WEBP", quality=cfg["qual"], method=6)
    img.save(od / f"{f:03d}.jpg", "JPEG", quality=84, subsampling=0, optimize=True)


def run(name):
    cfg = SETS[name]
    K, meta = build_states(cfg)
    F = cfg["fpb"] * BEATS
    jobs = [(name, cfg, K, meta, f, F) for f in range(F)]
    with Pool(8) as p:
        dbgall = {}
        for f, img, dbg in p.imap_unordered(render, jobs, chunksize=4):
            dbgall[f] = dbg
            save(name, cfg, f, img)
            if f % cfg["fpb"] == 0: img.save(ROOT / "tools" / "_qc" / f"{name}-K{f // cfg['fpb']}.png")
            if f == F - 1: img.save(ROOT / "tools" / "_qc" / f"{name}-K7.png")
    (ROOT / "tools" / "_qc" / f"edges-{name}.json").write_text(json.dumps({str(k): v for k, v in sorted(dbgall.items())}))
    return F


if __name__ == "__main__":
    which = sys.argv[1:] or list(SETS)
    (ROOT / "tools" / "_qc").mkdir(exist_ok=True)
    man = {"version": 2, "generator": "tools/render_frames.py (procedural, deterministic, no AI)", "beats": BEATS, "sets": {}}
    for nm in which:
        F = run(nm); c = SETS[nm]
        man["sets"][nm] = dict(w=c["W"], h=c["H"], count=F, path=f"frames/{nm}/", ext="webp", fallbackExt="jpg", pad=3, fpb=c["fpb"], box=list(c["box"]))
        print("rendered", nm, F)
    mp = OUT / "manifest.json"
    if len(which) < len(SETS) and mp.exists():
        old = json.loads(mp.read_text()); old["sets"].update(man["sets"]); man = {**old, "version": 2, "sets": old["sets"]}
    mp.write_text(json.dumps(man, indent=2))
