#!/usr/bin/env python3
"""Adversarial QC for the procedurally rendered frames. Exit code 1 on any FAIL.
Checks: repo hygiene (zero tracked __pycache__/.pyc), manifest parity, 100% WebP/JPG file-set &
dimension parity, renderer determinism, budgets, exact node counts per keyframe (image-based hole
counting + model), exact brand hexes, palette purity, figure stays inside the safe box (so text cards
never overlap), no pops between frames, keyframe joins, WebP/JPG visual parity. Writes
tools/_qc/qc-report.json and frames/figure-bbox.json."""
import json, math, pathlib, re, subprocess, sys
import numpy as np, cv2
from PIL import Image
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import render_frames as R

ROOT = R.ROOT; FR = ROOT / "frames"; QC_DIR = ROOT / "tools" / "_qc"
QC_DIR.mkdir(parents=True, exist_ok=True)
rep = {"fail": [], "warn": [], "hygiene": {}, "manifest": {}, "sets": {}}
def fail(m): rep["fail"].append(m); print("FAIL", m)
def warn(m): rep["warn"].append(m); print("WARN", m)

def check_repo_hygiene():
    """Verify zero tracked Python bytecode artifacts when running inside a git repository."""
    try:
        probe = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--is-inside-work-tree"], capture_output=True, text=True)
    except FileNotFoundError:
        rep["hygiene"] = {"skipped": "git executable not found"}
        return
    if probe.returncode != 0 or probe.stdout.strip() != "true":
        rep["hygiene"] = {"skipped": "not a git checkout"}
        return
    proc = subprocess.run(["git", "-C", str(ROOT), "-c", "core.quotepath=false", "ls-files", "-z"], capture_output=True, text=True)
    if proc.returncode != 0:
        fail(f"hygiene: git ls-files failed ({proc.stderr.strip()})")
        return
    tracked_pyc = [
        p for p in proc.stdout.split("\0") if p
        and re.search(r"(^|/)__pycache__/|\.py[cod]$|\$py\.class$", p, re.IGNORECASE)
    ]
    rep["hygiene"] = {"tracked_bytecode": tracked_pyc}
    if tracked_pyc:
        fail(f"hygiene: tracked Python bytecode artifacts found: {tracked_pyc}")

def check_manifest():
    """Verify frames/manifest.json matches render_frames.SETS and BEATS exactly."""
    mp = FR / "manifest.json"
    if not mp.exists():
        fail("manifest: frames/manifest.json is missing")
        return None
    man = json.loads(mp.read_text())
    if man.get("beats") != R.BEATS:
        fail(f"manifest: beats {man.get('beats')} != {R.BEATS}")
    msets = man.get("sets", {})
    if set(msets.keys()) != set(R.SETS.keys()):
        fail(f"manifest: sets {sorted(msets)} != {sorted(R.SETS)}")
    for name, cfg in R.SETS.items():
        s = msets.get(name, {})
        exp_F = cfg["fpb"] * R.BEATS
        expected = dict(
            w=cfg["W"], h=cfg["H"], count=exp_F, path=f"frames/{name}/",
            ext="webp", fallbackExt="jpg", pad=3, fpb=cfg["fpb"], box=list(cfg["box"]),
        )
        for k, v in expected.items():
            if s.get(k) != v:
                fail(f"manifest[{name}].{k}: {s.get(k)!r} != {v!r}")
    rep["manifest"] = {"beats": man.get("beats"), "sets": sorted(msets.keys())}
    return man

def check_determinism(name, cfg, K, meta):
    """Verify build_states() and render() produce strictly deterministic outputs across keyframes & transition beats."""
    fpb = cfg["fpb"]; F = fpb * R.BEATS
    K2, meta2 = R.build_states(cfg)
    if K != K2 or meta != meta2:
        fail(f"{name}: non-deterministic build_states() output")
        return False
    check_frames = sorted({0, fpb // 2, 3 * fpb + fpb // 2, F - 1})
    for f_idx in check_frames:
        _, img1, dbg1 = R.render((name, cfg, K, meta, f_idx, F))
        _, img2, dbg2 = R.render((name, cfg, K, meta, f_idx, F))
        if dbg1 != dbg2 or not np.array_equal(np.array(img1), np.array(img2)):
            fail(f"{name}: non-deterministic render() output on frame {f_idx}")
            return False
    return True

check_repo_hygiene()
check_manifest()

def ensure_qc_inputs(name, cfg, K, meta):
    """Regenerate gitignored lossless keyframe references and edge metadata on fresh checkouts."""
    fpb = cfg["fpb"]; F = fpb * R.BEATS
    for k in range(8):
        p = QC_DIR / f"{name}-K{k}.png"
        if not p.exists():
            f_idx = F - 1 if k == 7 else k * fpb
            _, img, _ = R.render((name, cfg, K, meta, f_idx, F))
            img.save(p)
    ep = QC_DIR / f"edges-{name}.json"
    if not ep.exists():
        edges = {str(f): R.frame_edges(cfg, K, f) for f in range(F)}
        ep.write_text(json.dumps(edges))

EXPECT = {  # keyframe -> {colour name: count}
    0: dict(dim=18), 1: dict(dim=18), 2: dict(blue=18), 3: dict(blue=18, amber=6), 4: dict(blue=18, amber=6, red=5),
    5: dict(blue=3, amber=3, red=3), 6: dict(amber=4, blue=4, red=1), 7: dict(blue=8, red=1)}
CN = {"dim": R.DIM, "blue": R.BLUE, "amber": R.AMBER, "red": R.RED}
BUDGET = {"desktop": dict(frames=168, avg=48 * 1024, total=8 * 2 ** 20), "mobile": dict(frames=112, avg=35 * 1024, total=4 * 2 ** 20)}

def colname(c):
    for k, v in CN.items():
        if tuple(c) == tuple(v): return k
    return None

for name, cfg in R.SETS.items():
    out = {}
    K, meta = R.build_states(cfg)
    ensure_qc_inputs(name, cfg, K, meta)
    out["deterministic"] = check_determinism(name, cfg, K, meta)
    W, H, fpb = cfg["W"], cfg["H"], cfg["fpb"]; F = fpb * R.BEATS
    # ---- 100% file-set parity, dimensions & budgets
    expected_stems = {f"{f:03d}" for f in range(F)}
    stray_files = sorted(
        p.name for p in (FR / name).iterdir()
        if p.is_file() and p.suffix.lower() not in (".webp", ".jpg")
    )
    if stray_files:
        fail(f"{name}: unexpected non-frame file(s) in frames/{name}/: {stray_files[:5]}")
    stems = {}
    for ext in ("webp", "jpg"):
        found = sorted((FR / name).glob(f"*.{ext}"))
        stems[ext] = {p.stem for p in found}
        missing = sorted(expected_stems - stems[ext])
        extra = sorted(stems[ext] - expected_stems)
        if missing: fail(f"{name}.{ext}: missing {len(missing)} frame(s), e.g. {missing[:5]}")
        if extra: fail(f"{name}.{ext}: unexpected extra frame(s) {extra[:5]}")
        sizes = []
        bad_dims = []
        for f in range(F):
            fp = FR / name / f"{f:03d}.{ext}"
            if not fp.exists(): continue
            sz = fp.stat().st_size
            if sz <= 0:
                fail(f"{name}: empty frame {fp.name}")
                continue
            sizes.append(sz)
            try:
                with Image.open(fp) as im_chk:
                    if im_chk.size != (W, H):
                        bad_dims.append((fp.name, im_chk.size))
            except (OSError, Image.UnidentifiedImageError) as exc:
                fail(f"{name}: unreadable frame {fp.name} ({exc})")
                continue
        if bad_dims: fail(f"{name}.{ext}: wrong dimensions {bad_dims[:3]} != {(W, H)}")
        out[ext] = dict(frames=len(sizes), total=sum(sizes), avg=int(sum(sizes) / max(1, len(sizes))), max=max(sizes, default=0))
    if stems["webp"] != stems["jpg"]:
        fail(f"{name}: webp/jpg stem parity mismatch ({len(stems['webp'])} webp vs {len(stems['jpg'])} jpg)")
    out["webp_jpg_parity_count"] = len(stems["webp"] & stems["jpg"])
    b = BUDGET[name]
    if out["webp"]["frames"] != b["frames"]: fail(f"{name}: frame count {out['webp']['frames']} != {b['frames']}")
    if out["jpg"]["frames"] != b["frames"]: fail(f"{name}: jpg frame count {out['jpg']['frames']} != {b['frames']}")
    if out["webp"]["avg"] > b["avg"]: fail(f"{name}: avg webp {out['webp']['avg']} > {b['avg']}")
    if out["webp"]["total"] > b["total"]: fail(f"{name}: total webp {out['webp']['total']} > {b['total']}")
    # ---- keyframes: counts + colours
    kfr = []
    for k in range(8):
        im = np.array(Image.open(ROOT / "tools" / "_qc" / f"{name}-K{k}.png").convert("RGB")).astype(int)
        wash = (np.abs(im - np.array(R.WASH)).max(axis=2) <= 2).astype(np.uint8)
        n, lab, st, cen = cv2.connectedComponentsWithStats(wash, connectivity=4)
        nodes_all = [(nid, n_) for nid, n_ in K[k]["nodes"].items() if n_["a"] >= 0.99]
        ticked = [(nid, n_) for nid, n_ in nodes_all if n_["tick"] > 0.5]
        nodes = [(nid, n_) for nid, n_ in nodes_all if n_["tick"] <= 0.5]   # tick nodes are counted by their amber ring blobs below
        # expected hole areas (tick nodes shrink)
        areas = [math.pi * (n_["r"] * n_["hole"]) ** 2 for _, n_ in nodes]
        lo, hi = 0.20 * min(areas), 1.6 * max(areas)
        holes = [i for i in range(1, n) if st[i, cv2.CC_STAT_LEFT] > 0 and st[i, cv2.CC_STAT_TOP] > 0
                 and st[i, cv2.CC_STAT_LEFT] + st[i, cv2.CC_STAT_WIDTH] < W and st[i, cv2.CC_STAT_TOP] + st[i, cv2.CC_STAT_HEIGHT] < H
                 and lo <= st[i, cv2.CC_STAT_AREA] <= hi]
        want = sum(EXPECT[k].values()) - len(ticked)
        got = len(holes)
        if ticked:
            am = (np.abs(im - np.array(R.AMBER)).max(axis=2) <= 3).astype(np.uint8)
            na, _, sta, _ = cv2.connectedComponentsWithStats(am, connectivity=4)
            ring_a = math.pi * min(n_["r"] ** 2 * (1 - n_["hole"] ** 2) for _, n_ in ticked)
            blobs = sum(1 for i in range(1, na) if sta[i, cv2.CC_STAT_AREA] >= 0.4 * ring_a)
            if blobs != len(ticked): fail(f"{name} K{k}: amber tick-node rings {blobs} != {len(ticked)}")
        # background gears have a hole too (mist ring, wash hole); remove them: they touch the border region / far from nodes
        bg = 0
        for i in holes:
            cx, cy = cen[i]
            if not any(math.hypot(cx - n_["x"], cy - n_["y"]) <= n_["r"] for _, n_ in nodes): bg += 1
        got_nodes = got - bg
        if got_nodes != want: fail(f"{name} K{k}: node holes {got_nodes} != expected {want}")
        # model count by colour
        by = {}
        for nid, n_ in nodes_all:
            cname = colname(n_["col"]); by[cname] = by.get(cname, 0) + 1
        if by != EXPECT[k]: fail(f"{name} K{k}: model colours {by} != {EXPECT[k]}")
        # exact hex: sample the ring band of every node at 16 angles; need >=1 exact match
        bad = 0
        for nid, n_ in nodes_all:
            band = n_["r"] * (1 + n_["hole"]) / 2; ok = False
            for ai in range(16):
                a = ai * math.pi / 8; x = int(round(n_["x"] + band * math.cos(a))); y = int(round(n_["y"] + band * math.sin(a)))
                if 0 <= x < W and 0 <= y < H and tuple(im[y, x]) == tuple(n_["col"]): ok = True; break
            if not ok: bad += 1
        if bad: fail(f"{name} K{k}: {bad} nodes without an exact-hex ring pixel")
        # palette purity: any colour covering >0.15 % of pixels must be a brand colour
        flat = im.reshape(-1, 3); u, c = np.unique(flat, axis=0, return_counts=True)
        thin = R.mix(R.GREY, R.WASH, 0.30); spoke = R.mix(R.GREY, R.WASH, 0.55)   # documented tints of Gear Grey for connector lines
        pal = [R.WASH, R.MIST, R.GREY, R.BLUE, R.RED, R.AMBER, R.NAVY, R.DIM, thin, spoke]
        def explained(uu):
            uu = np.array(uu, float)
            for p in pal:
                if max(abs(uu - np.array(p))) <= (9 if p in (R.WASH, R.MIST, thin, spoke) else 3): return True
            for i, p in enumerate(pal):          # anti-aliasing: a point on the segment between two palette colours
                for qq in pal[i + 1:]:
                    p_, q_ = np.array(p, float), np.array(qq, float); v = q_ - p_
                    t = float(np.clip(np.dot(uu - p_, v) / max(1e-9, np.dot(v, v)), 0, 1))
                    if np.abs(uu - (p_ + v * t)).max() <= 4: return True
            return False
        off = [(tuple(map(int, uu)), int(cc)) for uu, cc in zip(u, c) if cc > 0.0015 * W * H and not explained(uu)]
        if off: fail(f"{name} K{k}: non-palette colours >0.15% of pixels: {off[:3]}")
        kfr.append(dict(k=k, holes=got_nodes, expected=want, by=by))
    out["keyframes"] = kfr
    # ---- bbox per frame / safe box / pops
    bl, bt, br, bb = [v for v in meta["box"]]
    tol = 0.005
    sb = (bl - tol * W, bt - tol * H, br + tol * W, bb + tol * H)
    boxes = []; prev = None; diffs = []; parity_diffs = {}
    for f in range(F):
        wp = FR / name / f"{f:03d}.webp"
        jp = FR / name / f"{f:03d}.jpg"
        if not wp.exists():
            boxes.append(None)
            continue
        with Image.open(wp) as wf:
            a = np.array(wf.convert("RGB")).astype(int)
        if jp.exists():
            with Image.open(jp) as jf:
                ja = np.array(jf.convert("RGB")).astype(int)
            d_val = float(np.abs(a - ja).mean())
            parity_diffs[f] = round(d_val, 3)
            if d_val > 1.5:
                fail(f"{name}: webp/jpg visual mismatch on frame {f:03d}: {d_val:.2f}")
        dw = np.abs(a - np.array(R.WASH)).sum(axis=2); dm = np.abs(a - np.array(R.MIST)).sum(axis=2)
        m = np.minimum(dw, dm) > 45          # not background wash, not the mist background gears
        # drop the two background gears: they are mist (diff small) so already excluded
        ys, xs = np.where(m)
        bbx = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())] if len(xs) else None
        boxes.append(bbx)
        if bbx and (bbx[0] < sb[0] or bbx[1] < sb[1] or bbx[2] > sb[2] or bbx[3] > sb[3]):
            fail(f"{name} frame {f}: figure bbox {bbx} outside safe box {[round(v) for v in sb]}")
        if prev is not None: diffs.append(float(np.abs(a - prev).mean()))
        prev = a
    med = float(np.median(diffs)) if diffs else 0.0; mx = max(diffs, default=0.0)
    out["pops"] = dict(median=round(med, 4), max=round(mx, 4), worst_frame=(int(np.argmax(diffs)) + 1) if diffs else 0)
    # a pop = a single step much larger than BOTH neighbours (a smooth bell of motion is fine)
    pops = [i + 1 for i in range(1, len(diffs) - 1) if diffs[i] > 2.0 * max(diffs[i - 1], diffs[i + 1]) + 0.8]
    out["pops"]["pop_frames"] = pops
    if pops: fail(f"{name}: frame-to-frame pops at {pops}")
    # ---- keyframe join (frame at beat start == K_b, plus final K7 == F-1) + 100% webp/jpg visual parity
    for kf in range(0, R.BEATS + 1):
        f_idx = F - 1 if kf == R.BEATS else kf * fpb
        wp = FR / name / f"{f_idx:03d}.webp"
        if not wp.exists():
            continue
        with Image.open(ROOT / "tools" / "_qc" / f"{name}-K{kf}.png") as im_f:
            im = np.array(im_f.convert("RGB")).astype(int)
        with Image.open(wp) as w_f:
            w = np.array(w_f.convert("RGB")).astype(int)
        e = float(np.abs(im - w).mean())
        if e > 1.0: fail(f"{name}: webp of K{kf} (frame {f_idx}) deviates {e:.2f} from lossless")
    out["webp_vs_jpg_mean_abs_diff"] = parity_diffs.get(50)
    out["webp_vs_jpg_max_mean_abs_diff"] = max(parity_diffs.values(), default=None)
    out["webp_vs_jpg_checked_frames"] = len(parity_diffs)
    rep["sets"][name] = out
    if len(boxes) == F and None not in boxes:
        (FR / "figure-bbox.json").write_text(json.dumps({**(json.loads((FR / "figure-bbox.json").read_text()) if (FR / "figure-bbox.json").exists() else {}), name: boxes}))
# ---------------------------------------------------------------- v3 checks: solid fills inside the palette, lines not compressed/stubby, group size
PCTS = [0, 7, 15, 22, 30, 37, 45, 52, 60, 67, 75, 82, 90, 97, 100]
def sample_frames(F): return {p: int(p * (F - 1) / 100 + 0.5) for p in PCTS}

def lab(rgb):
    a = np.array(rgb, np.float32).reshape(-1, 1, 3) / 255.0
    return cv2.cvtColor(a, cv2.COLOR_RGB2LAB).reshape(-1, 3)

_pal_pts = [R.WASH, R.MIST, R.GREY, R.BLUE, R.RED, R.AMBER, R.NAVY, R.DIM]
_segs = [(R.WASH, c) for c in (R.GREY, R.BLUE, R.RED, R.AMBER, R.NAVY, R.DIM, R.MIST)]   # alpha fades toward wash + documented grey line tints
_PL = lab(_pal_pts); _SEG_RGB = [(np.array(a, np.float32), np.array(b, np.float32)) for a, b in _segs]
DE_TOL = 9.0

def offpalette_blobs(img):
    """solid (locally flat) regions whose colour is outside the palette and outside every wash-fade segment (delta-E76 > DE_TOL)."""
    a = img.astype(np.int16)
    flat = np.ones(a.shape[:2], bool)
    for dy, dx in ((0, 1), (1, 0), (0, -1), (-1, 0)):
        sh = np.roll(a, (dy, dx), axis=(0, 1))
        flat &= np.abs(a - sh).max(axis=2) <= 6
    bgd = np.abs(a - np.array(R.WASH)).max(axis=2) <= 6
    cand = flat & ~bgd
    ys, xs = np.where(cand)
    if len(xs) == 0: return 0, None
    px = img[ys, xs].astype(np.float32); L = lab(img[ys, xs])
    dmin = np.min(np.linalg.norm(L[:, None, :] - _PL[None], axis=2), axis=1)
    for p0, q0 in _SEG_RGB:        # wash-fades are straight lines in sRGB (that is how the renderer mixes), so project in RGB, compare in Lab
        v = q0 - p0; t = np.clip(((px - p0) @ v) / float(v @ v), 0, 1)
        pt = p0 + t[:, None] * v
        dmin = np.minimum(dmin, np.linalg.norm(L - lab(np.rint(pt).astype(np.uint8)), axis=1))
    bad = np.zeros(a.shape[:2], np.uint8); bad[ys[dmin > DE_TOL], xs[dmin > DE_TOL]] = 1
    n, lb, st, cen = cv2.connectedComponentsWithStats(bad, connectivity=8)
    big = [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] >= 12]
    ex = tuple(int(v) for v in np.median(img[lb == big[0]], axis=0)) + (f'at x{int(cen[big[0]][0])} y{int(cen[big[0]][1])}',) if big else None
    return len(big), ex

def edge_problems(rows, W, H, cfgd):
    """rows: [a, c, p, alpha, L, ra, rb, w, arrow] of edges drawn in a frame. Returns list of problem strings."""
    out = []
    for a, c, p, al, L, ra, rb, w, arrow in rows:
        if al < 0.3 or p <= 0.003: continue
        vis = min(p * L, L - rb) - ra
        if a == "hub": ra = 0.0; vis = min(p * L, L - rb)
        if p >= 0.999:
            gap = L - ra - rb
            if a != "hub" and gap < 2.0: out.append(f"{a}-{c} compressed (visible gap {gap:.1f}px)")
            if w < 1.5: out.append(f"{a}-{c} hairline (w {w:.1f})")
        elif 0 < vis < max(1.5 * w, 3.0):
            out.append(f"{a}-{c} stub (visible {vis:.1f}px, p {p:.2f})")
    return out

for name, cfg in R.SETS.items():
    W, H, fpb = cfg["W"], cfg["H"], cfg["fpb"]; F = fpb * R.BEATS
    K, meta = R.build_states(cfg)
    smp = sample_frames(F); sset = set(smp.values())
    dbg = json.loads((ROOT / "tools" / "_qc" / f"edges-{name}.json").read_text())
    bad_frames = []; stub_runs = {}; stub_sample = []
    for f in range(F):
        wp = FR / name / f"{f:03d}.webp"
        if not wp.exists(): continue
        with Image.open(wp) as wf:
            img = np.array(wf.convert("RGB"))
        nb, ex = offpalette_blobs(img)
        if nb: bad_frames.append(f)
        if nb and f in sset: fail(f"{name} frame {f} (sample): {nb} solid off-palette region(s), e.g. rgb{ex}")
        probs = edge_problems(dbg[str(f)], W, H, cfg)
        for pr in probs:
            key = pr.split(" ")[0]; stub_runs.setdefault(key, []).append(f)
            if f in sset: fail(f"{name} frame {f} (sample): line {pr}")
    run = best = 0; prevf = -9; worst_at = None
    for f in bad_frames:
        run = run + 1 if f == prevf + 1 else 1; prevf = f
        if run > best: best, worst_at = run, f
    if best > 2: fail(f"{name}: off-palette solid fills on {best} consecutive frames (ending {worst_at}); max allowed 2")
    rep["sets"][name]["offpalette_frames"] = bad_frames; rep["sets"][name]["max_consecutive_offpalette"] = best
    for key, fs in stub_runs.items():     # a line may be a stub while growing/retracting, but for <= 3 consecutive frames
        r_ = b_ = 0; pf = -9
        for f in fs:
            r_ = r_ + 1 if f == pf + 1 else 1; pf = f; b_ = max(b_, r_)
        if b_ > 3: fail(f"{name}: line {key} is a stub/compressed on {b_} consecutive frames (e.g. {fs[:4]})")
    rep["sets"][name]["line_issue_edges"] = len(stub_runs)
    # group size: K4 pyramid+amber group width >= 55 % of its K3 width
    def gw(k):
        xs = [(n_["x"] - n_["r"], n_["x"] + n_["r"]) for nid, n_ in K[k]["nodes"].items() if nid[0] in "ga" and n_["a"] > 0.5]
        return max(x[1] for x in xs) - min(x[0] for x in xs)
    def pw(k):
        xs = [(n_["x"] - n_["r"], n_["x"] + n_["r"]) for nid, n_ in K[k]["nodes"].items() if nid[0] == "g" and n_["a"] > 0.5]
        return max(x[1] for x in xs) - min(x[0] for x in xs)
    r_all, r_py = gw(4) / gw(3), pw(4) / pw(3)
    rep["sets"][name]["group_width_ratio_k4_k3"] = round(r_all, 3); rep["sets"][name]["pyramid_width_ratio_k4_k3"] = round(r_py, 3)
    if r_all < 0.55 or r_py < 0.55: fail(f"{name}: K4 group shrank to {r_all:.2f} (pyramid {r_py:.2f}) of its K3 width (min 0.55)")
    # K4 connections present: a(first amber)->r0 edge and every amber joined to its tier end
    ed = K[4]["edges"]
    link = ("a4" if W > H else "a0", "r0")
    if link not in ed: fail(f"{name}: K4 pipeline not linked to the group")
    amb_linked = {a for (a, b) in ed if a[0] == "a"}
    if len(amb_linked & {f"a{i}" for i in range(6)}) != 6: fail(f"{name}: not all 6 amber nodes joined at K4")
    rep["sets"][name]["samples"] = smp
# ---------------------------------------------------------------- v4: stray isolated ghost blobs (faint leftovers / elements growing early)
_FULL = [np.array(c, np.int16) for c in (R.BLUE, R.RED, R.AMBER, R.GREY, R.NAVY, R.DIM)]
def ghost_blobs(img):
    """isolated components (not touching anything else) that are visible but washed-out: no pixel within 60/255 per channel of a full
    palette colour. A real node that is fading in or out has such a stage for a frame or two; a stray ghost stays for many."""
    a = img.astype(np.int16)
    dW = np.abs(a - np.array(R.WASH)).max(axis=2); dM = np.abs(a - np.array(R.MIST)).max(axis=2)
    m = (np.minimum(dW, dM) > 14).astype(np.uint8)
    n, lb, st, cen = cv2.connectedComponentsWithStats(m, connectivity=8)
    out = []
    for i in range(1, n):
        if st[i, cv2.CC_STAT_AREA] < 10: continue
        px = a[lb == i]
        sat = any((np.abs(px - c).max(axis=1) <= 60).any() for c in _FULL)
        if not sat: out.append((int(cen[i][0]), int(cen[i][1]), int(st[i, cv2.CC_STAT_AREA])))
    return out

for name, cfg in R.SETS.items():
    F = cfg["fpb"] * R.BEATS; smp = sample_frames(F); sset = set(smp.values())
    gf = {}
    for f in range(F):
        wp = FR / name / f"{f:03d}.webp"
        if not wp.exists(): continue
        with Image.open(wp) as wf:
            g = ghost_blobs(np.array(wf.convert("RGB")))
        if g: gf[f] = g
    run = best = 0; prev = -9; at = None
    for f in sorted(gf):
        run = run + 1 if f == prev + 1 else 1; prev = f
        if run > best: best, at = run, f
    rep["sets"][name]["ghost_frames"] = {str(k): v for k, v in gf.items()}; rep["sets"][name]["max_consecutive_ghost"] = best
    for f in sorted(sset & set(gf)): fail(f"{name} frame {f} (sample): stray ghost blob(s) {gf[f]}")
    if best > 2: fail(f"{name}: stray washed-out ghost blob on {best} consecutive frames (ending {at}, e.g. {gf[at]}); max allowed 2")
(ROOT / "tools" / "_qc" / "qc-report.json").write_text(json.dumps(rep, indent=2))
print(json.dumps({k: {x: (v[x] if x != 'keyframes' else 'ok') for x in v} for k, v in rep['sets'].items()}, indent=1))
print("RESULT", "FAIL" if rep["fail"] else "PASS", len(rep["fail"]), "fails", len(rep["warn"]), "warns")
sys.exit(1 if rep["fail"] else 0)
