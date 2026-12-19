# Step 2 of the light bake: Cycles path-traced irradiance for the apartment, in three.js units.
#
# Whole pipeline (re-run after moving / changing anything static in the room; Blender 5.2, brew install --cask blender):
#   1. scene dump -> .local/bake/scene.json/.bin: src/bake/export-scene.js exportBakeScene(apt) on a page that built the
#      scene with src/scene/apartment.js (a headless browser script saves its result; the consuming project has one)
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P scripts/bake/bake.py -- --samples 1024
#                                                               # 2. unwrap + bake -> public/bake/ (~10 min on a recent GPU)
#   node scripts/bake/pack-uv.mjs                               # 3. smaller UV download (lossless)
#   then check the page (night). Light-only changes: --stage bake (keeps the UVs, skips step 1).
#
#   options: [--in .local/bake] [--out public/bake] [--res 4096] [--screens-res 2048] [--samples 1024]
#            [--stage all|prep|bake] [--layers night,screens]  (day: the old daylight layer, no longer used) [--pad 6] [--no-denoise]
#            [--lamp <item id>] (default lampara-simrishamn) [--screen-items id,id,…] (default: every mesh named 'screen')
#
# Reads .local/bake/scene.json/.bin (step 1) and writes:
#   public/bake/lightmap.json        layers (file, decode scale/gamma), per-mesh entries (vertex/index counts, centre)
#   public/bake/lightmap-uv.bin.gz   per mesh: uv1 (uint16 normalised) for every vertex + the vertices split at UV seams
#   public/bake/night.jpg (+ -2k.jpg for the lighter presets), screens.jpg (day.jpg with --layers day)   gamma-encoded irradiance atlases
#   .local/bake/prep.blend           the unwrapped scene (--stage bake re-bakes lights without re-unwrapping)
#   .local/bake/<layer>.exr          raw float bakes (denoised), for inspection
#
# Units. Cycles' DIFFUSE bake (direct + indirect, no colour) is D = E / pi, the factor that turns albedo into outgoing
# radiance. three.js gives a Lambert surface diffuseColor * E / pi as well, and its lights are physical: a PointLight of
# I candela gives E = I / d^2, a DirectionalLight of S gives E = S cos(theta). Measured in Cycles 5.2: a 1 W point light
# at 1 m bakes 1 / (4 pi^2), a sun of strength 1 bakes 1 / pi, a world of strength 1 bakes 1. So a three.js point/spot
# light of I cd is a Blender light of 4 pi I W, a sun keeps its strength, and emission / world colours are radiance as in
# three. The runtime (src/bake/bake.js) then shades diffuseColor * D, consistent with the realtime objects.
#
# Encoding: v = (D / scale) ^ (1 / gamma) in an 8-bit JPG (sRGB-agnostic raw bytes); decode D = scale * v ^ gamma.
import bpy, bmesh, json, math, os, sys, time, gzip
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from bpy_extras.bmesh_utils import bmesh_linked_uv_islands

# ---------------------------------------------------------------------------------------------------------------
# Light rig (three.js units; see the header). The realtime rig's fakes (warm fill behind the camera, the "city" spot,
# hemisphere / ambient, the screen glow spots) are NOT used: here the bounce is real.
RIG = {
    # day: sun (apartment.js SUN_DIR / LIGHTING.dia.sun) + the sky seen through the windows (measured from the vista
    # render at the window: zenith, horizon, ground below the horizon)
    'sun_dir': (0.35, 0.62, -0.7),        # towards the sun, room frame (three: y up)
    'sun_strength': 3.2,
    'sun_angle_deg': 1.2,                 # a touch softer than the real 0.53 deg
    'sun_color': (1.0, 0.945, 0.86),      # '#fff1dc' linear-ish
    # (measured zenith (0.27, 0.45, 0.78), horizon (0.52, 0.64, 0.82), ground (0.06, 0.09, 0.11); white-balanced
    # towards neutral here, as a camera / the eye would, or the daylit room comes out blue-grey)
    'sky_day': {'zenith': (0.40, 0.50, 0.66), 'horizon': (0.62, 0.66, 0.72), 'ground': (0.13, 0.12, 0.10)},
    # x the sky / night-sky radiance: the realtime look is fill-heavy (probe GI, hemisphere, a 60 cd spot through the
    # window), a brighter sky keeps the daylit room from looking like a cave next to it
    'sky_gain': 2.0,
    'night_sky_gain': 1.0,
    # night: dark sky, the city's glow on the horizon, dark sea/forest
    'sky_night': {'zenith': (0.003, 0.005, 0.014), 'horizon': (0.03, 0.026, 0.022), 'ground': (0.004, 0.005, 0.008)},
    # the realtime rig's window spot ('city' in apartment.js LIGHTING: a broad spot 2.6 m outside the window aimed into
    # the room; by day it is the sky's beam through the blinds, by night the city's cool glow), here with a 0.4 m
    # radius so the blind stripes come out soft
    'window_spot': {'position': (0.3, 2.4, -2.6), 'target': (0.1, 0.8, 1.3), 'angle': 0.75, 'penumbra': 0.7, 'radius': 0.4,
                    'day': {'cd': 60, 'color': '#dbe8ff'}, 'night': {'cd': 9, 'color': '#9db6ff'}},
    # the floor lamp (night only): three sphere lights inside the opal globes. The realtime lamp uses 0.04 cd plus a fake
    # fill; matched to the screens' units (monitor 3.2 = ~250 nit) a 190 lm globe is ~0.25 cd here.
    'lamp_cd': 1.5,
    'lamp_radius': 0.07,
    # other asset lights (e.g. ceiling fixtures; on in both modes as in the realtime scene) keep their intensity x this
    'asset_light_gain': 1.0,
    # screens layer: the screens' mean emissive radiance x this
    'screen_gain': 1.0,
}
# what bakes into which layer
LAYERS = {
    'day': {'world': 'sky_day', 'sun': True, 'lamp': False, 'assets': True, 'screens': False, 'spot_day': True, 'spot_night': False},
    'night': {'world': 'sky_night', 'sun': False, 'lamp': True, 'assets': True, 'screens': False, 'spot_day': False, 'spot_night': True},
    'screens': {'world': None, 'sun': False, 'lamp': False, 'assets': False, 'screens': True, 'spot_day': False, 'spot_night': False},
}
GAMMA = 2.2
DENSITY_MIN = 0.12  # texel density of surfaces no site camera sees, relative to one 1 m from a camera
DENSITY_MAX = 1.6
PROBE_AT = (-0.4, 1.3, 1.9)  # apartment.js PROBE_AT: the reflection capture also "sees" the room

# ---------------------------------------------------------------------------------------------------------------
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default):
    return argv[argv.index(name) + 1] if name in argv else default
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
IN = os.path.abspath(arg('--in', os.path.join(ROOT, '.local', 'bake')))
OUT = os.path.abspath(arg('--out', os.path.join(ROOT, 'public', 'bake')))
RES = int(arg('--res', 4096))
SRES = int(arg('--screens-res', 2048))
SAMPLES = int(arg('--samples', 1024))
STAGE = arg('--stage', 'all')
LAYER_LIST = arg('--layers', 'night,screens').split(',')
DENOISE = '--no-denoise' not in argv
PAD_PX = int(arg('--pad', 6))   # gap between UV islands: 3 px of padding each (the runtime's cubic B-spline reads 2;
                                # the 2048 versions keep 1.5 px and are sampled bilinearly)
SHAPE = arg('--shape', 'CONCAVE')
# which items are the floor lamp (its globes get the rig's candela) and which items' 'screen' meshes are emitters
# (empty: every mesh named 'screen')
LAMP_ITEM = arg('--lamp', 'lampara-simrishamn')
SCREEN_ITEMS = [s for s in arg('--screen-items', '').split(',') if s]
BLEND = os.path.join(IN, 'prep.blend')
T0 = time.time()
def log(*a):
    print(f'[bake {time.time() - T0:7.1f}s]', *a, flush=True)

def b3(v):  # three (x, y up, z) -> Blender (x, -z, y up)
    return (v[0], -v[2], v[1])

def hex_lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)

def np_b3(a):
    return np.stack([a[:, 0], -a[:, 2], a[:, 1]], axis=1)

# ---------------------------------------------------------------------------------------------------------------
def load_scene():
    j = json.load(open(os.path.join(IN, 'scene.json')))
    b = open(os.path.join(IN, 'scene.bin'), 'rb').read()
    for m in j['meshes']:
        if m['role'] == 'skip':
            continue
        m['P'] = np.frombuffer(b, np.float32, m['verts'] * 3, m['positions']).reshape(-1, 3)
        m['N'] = np.frombuffer(b, np.float32, m['verts'] * 3, m['normals']).reshape(-1, 3)
        m['I'] = np.frombuffer(b, np.uint32, m['tris'] * 3, m['indices']).reshape(-1, 3).astype(np.int64)
        m['TM'] = np.frombuffer(b, np.int16, m['tris'], m['triMat']).astype(np.int64)
    return j

def is_lamp_globe(m):
    return m['item'] == LAMP_ITEM and m['name'].startswith('globe-')

def is_screen(m):
    return m['name'] == 'screen' and (not SCREEN_ITEMS or m['item'] in SCREEN_ITEMS)

def build_mesh(name, parts, weld):
    """parts: [(mesh_index, P, N, tris(n,3) into P, mat(n), tri_ids(n))] -> object; face attrs src / tri."""
    verts, faces, lnorm, mats, src, tri = [], [], [], [], [], []
    base = 0
    for mi, P, N, T, M, TI in parts:
        if weld:
            q = np.round(P / 1e-5).astype(np.int64)
            _, first, inv = np.unique(q, axis=0, return_index=True, return_inverse=True)
            inv = inv.reshape(-1)
            V = P[first]
            F = inv[T]
        else:
            V, F = P, T
        ok = (F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])
        verts.append(np_b3(V)); faces.append(F[ok] + base); base += len(V)
        lnorm.append(np_b3(N[T[ok]].reshape(-1, 3)))
        mats.append(M[ok]); src.append(np.full(ok.sum(), mi)); tri.append(TI[ok])
    V = np.concatenate(verts).astype(np.float32); F = np.concatenate(faces).astype(np.int32)
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(V)); me.vertices.foreach_set('co', V.ravel())
    me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.ravel())
    me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(0, F.size, 3, dtype=np.int32))
    me.update(calc_edges=True)
    ln = np.concatenate(lnorm)
    ln /= np.maximum(np.linalg.norm(ln, axis=1, keepdims=True), 1e-8)
    me.shade_smooth()
    me.normals_split_custom_set([tuple(x) for x in ln])
    allm = np.concatenate(mats)
    me['mat_ids'] = sorted(set(int(x) for x in allm))
    slot = {m: i for i, m in enumerate(me['mat_ids'])}
    me.polygons.foreach_set('material_index', np.array([slot[int(x)] for x in allm], dtype=np.int32))
    a = me.attributes.new('src', 'INT', 'FACE'); a.data.foreach_set('value', np.concatenate(src).astype(np.int32))
    a = me.attributes.new('tri', 'INT', 'FACE'); a.data.foreach_set('value', np.concatenate(tri).astype(np.int32))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob

def make_material(i, d):
    mat = bpy.data.materials.new(f'm{i:03d}_{d["name"][:40]}')
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes['Principled BSDF']
    alb = [min(0.95, max(0.0, c)) for c in d['albedo']]
    bsdf.inputs['Base Color'].default_value = (*alb, 1)
    bsdf.inputs['Roughness'].default_value = float(min(1, max(0.03, d['roughness'])))
    bsdf.inputs['Metallic'].default_value = float(min(1, max(0, d['metalness'])))
    a = float(d['alpha'])
    if a < 0.98:
        bsdf.inputs['Alpha'].default_value = max(0.0, a)
    if d['transmission'] > 0.05:
        bsdf.inputs['Transmission Weight'].default_value = float(d['transmission'])
    em = d['emission']
    bsdf.inputs['Emission Color'].default_value = (*[max(0.0, c) for c in em], 1)
    bsdf.inputs['Emission Strength'].default_value = 0.0
    mat['emission'] = list(em)
    mat['cls'] = d['cls']
    return mat

# ---------------------------------------------------------------------------------------------------------------
def uv_cover(me):
    uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers['lm'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 3, 2)
    a = np.abs((uv[:, 1, 0] - uv[:, 0, 0]) * (uv[:, 2, 1] - uv[:, 0, 1]) - (uv[:, 2, 0] - uv[:, 0, 0]) * (uv[:, 1, 1] - uv[:, 0, 1])) * 0.5
    return float(a.sum()), uv.reshape(-1, 2).min(0), uv.reshape(-1, 2).max(0)

def prep():
    log('scene', IN)
    j = load_scene()
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    mats = j['materials']
    lit_parts, other_parts, screen_mat_ids = [], [], set()
    CLS = np.array([d['cls'] for d in mats] + ['none'])  # index -1 (triangle not drawn) -> 'none'
    for mi, m in enumerate(j['meshes']):
        if m['role'] == 'skip' or is_lamp_globe(m):
            continue
        TM = m['TM']
        tcls = CLS[TM]  # TM = -1 -> 'none'
        TI = np.arange(len(TM))
        # baked slots (classify.js bakeSlots: lit + weak emissive surfaces that are not light sources)
        bake_ids = np.array([m['slots'][s] for s in m.get('litSlots', [])] or [-2])
        lit = np.isin(TM, bake_ids) & (m['role'] == 'bake')
        oth = ~lit & ((tcls == 'lit') | (tcls == 'emit') | (tcls == 'flat'))
        if lit.any():
            lit_parts.append((mi, m['P'], m['N'], m['I'][lit], TM[lit], TI[lit]))
        if oth.any():
            other_parts.append((mi, m['P'], m['N'], m['I'][oth], TM[oth], TI[oth]))
            if is_screen(m):
                screen_mat_ids.update(int(t) for t in TM[oth & (tcls == 'emit')])
    log(f'lit parts {len(lit_parts)}, other parts {len(other_parts)}, screen materials {sorted(screen_mat_ids)}')
    L = build_mesh('LIT', lit_parts, weld=True)
    O = build_mesh('OTHER', other_parts, weld=False)
    bmats = {}
    for ob in (L, O):
        for mid in ob.data['mat_ids']:
            if mid not in bmats:
                bmats[mid] = make_material(mid, mats[mid])
                bmats[mid]['screen'] = mid in screen_mat_ids
            ob.data.materials.append(bmats[mid])
    log(f'LIT {len(L.data.polygons)} faces / {len(L.data.vertices)} verts, OTHER {len(O.data.polygons)} faces')

    # ---- importance per face: seen from the page's cameras (and the reflection probe), closer = denser ----
    allV, allF, off = [], [], 0
    for ob in (L, O):
        n = len(ob.data.vertices)
        co = np.empty(n * 3, np.float32); ob.data.vertices.foreach_get('co', co)
        vi = np.empty(len(ob.data.loops), np.int32); ob.data.loops.foreach_get('vertex_index', vi)
        allV.append(co.reshape(-1, 3)); allF.append(vi.reshape(-1, 3) + off); off += n
    V = np.concatenate(allV); F = np.concatenate(allF)
    bvh = BVHTree.FromPolygons(V.tolist(), F.tolist(), all_triangles=True)
    me = L.data
    nf = len(me.polygons)
    cen = np.empty(nf * 3, np.float32); me.polygons.foreach_get('center', cen); cen = cen.reshape(-1, 3)
    nor = np.empty(nf * 3, np.float32); me.polygons.foreach_get('normal', nor); nor = nor.reshape(-1, 3)
    area = np.empty(nf, np.float32); me.polygons.foreach_get('area', area)
    cams = [(Vector(b3(v['position'])), Vector(b3(v['target'])) - Vector(b3(v['position'])) if v.get('target') else None, 1.0) for v in j['views']]
    cams.append((Vector(b3(PROBE_AT)), None, 0.6))
    imp = np.zeros(nf, np.float32)
    cos_cone = math.cos(math.radians(62))
    for (cp, fwd, w) in cams:
        if fwd is not None:
            fwd = fwd.normalized()
        d = np.array(cp)[None, :] - cen
        dist = np.linalg.norm(d, axis=1)
        dn = d / np.maximum(dist[:, None], 1e-6)
        facing = (dn * nor).sum(1) > 0.02
        if fwd is not None:
            facing &= (-dn @ np.array(fwd)) > cos_cone
        cand = np.nonzero(facing)[0]
        score = w / np.maximum(dist, 0.6)
        for f in cand:
            if score[f] <= imp[f]:
                continue
            p = Vector(cen[f] + nor[f] * 1e-3)
            dv = Vector(dn[f])
            hit = bvh.ray_cast(p, dv, float(dist[f]) - 0.02)
            if hit[0] is None:
                imp[f] = score[f]
    seen = imp > 0
    log(f'importance: {seen.mean() * 100:.1f}% faces seen ({area[seen].sum():.1f} of {area.sum():.1f} m2)')

    # ---- unwrap: smart project, then per-island scale = (3D / UV area)^0.5 * density(importance), then pack ----
    bpy.context.view_layer.objects.active = L
    for o in bpy.context.scene.objects:
        o.select_set(o == L)
    L.data.uv_layers.new(name='lm')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    log('smart project: uv cover', uv_cover(L.data))
    bpy.ops.object.mode_set(mode='EDIT')
    bm = bmesh.from_edit_mesh(L.data)
    bm.faces.ensure_lookup_table()
    uvl = bm.loops.layers.uv.active
    islands = bmesh_linked_uv_islands(bm, uvl)
    log(f'{len(islands)} islands')
    # smart project keeps UVs proportional to 3D size already, but sliver faces can project to ~0 UV area: their
    # area ratio is clamped around the median so one island never dwarfs the rest in the packer
    stats = []
    for isl in islands:
        a3 = 0.0; auv = 0.0; wi = 0.0
        for f in isl:
            a = area[f.index]
            a3 += a; wi += a * imp[f.index] ** 2
            l0, l1, l2 = f.loops[0][uvl].uv, f.loops[1][uvl].uv, f.loops[2][uvl].uv
            auv += abs((l1.x - l0.x) * (l2.y - l0.y) - (l2.x - l0.x) * (l1.y - l0.y)) * 0.5
        stats.append((a3, auv, wi))
    ratios = [math.sqrt(a3 / auv) for a3, auv, _ in stats if a3 > 1e-9 and auv > 1e-14]
    med = float(np.median(ratios)) if ratios else 1.0
    for isl, (a3, auv, wi) in zip(islands, stats):
        r = math.sqrt(a3 / auv) if (a3 > 1e-9 and auv > 1e-14) else med
        r = min(med * 3, max(med / 3, r))
        dens = min(DENSITY_MAX, max(DENSITY_MIN, math.sqrt(wi / a3))) if a3 > 0 else DENSITY_MIN
        k = r * dens / med
        c = Vector((0, 0)); n = 0
        for f in isl:
            for l in f.loops:
                c += l[uvl].uv; n += 1
        c /= max(n, 1)
        for f in isl:
            for l in f.loops:
                l[uvl].uv = c + (l[uvl].uv - c) * k
    # everything into the 0-1 tile (pack_islands packs each island into its closest UDIM tile)
    lo = Vector((1e9, 1e9)); hi = Vector((-1e9, -1e9))
    for f in bm.faces:
        for l in f.loops:
            u = l[uvl].uv
            lo.x = min(lo.x, u.x); lo.y = min(lo.y, u.y); hi.x = max(hi.x, u.x); hi.y = max(hi.y, u.y)
    span = max(hi.x - lo.x, hi.y - lo.y) * 1.001
    for f in bm.faces:
        for l in f.loops:
            l[uvl].uv = (l[uvl].uv - lo) / span
    bmesh.update_edit_mesh(L.data)
    del bm, islands
    bpy.ops.object.mode_set(mode='OBJECT')  # flush the bmesh edits before the packer reads the mesh
    log('scaled islands: uv cover', uv_cover(L.data))
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.context.scene.tool_settings.use_uv_select_sync = True  # mesh selection = UV selection (no UV editor here)
    bpy.ops.mesh.select_all(action='SELECT')
    t = time.time()
    bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM', rotate=True, rotate_method='ANY', scale=True, merge_overlap=False,
                            margin_method='FRACTION', margin=PAD_PX / RES, shape_method=SHAPE)
    bpy.ops.object.mode_set(mode='OBJECT')
    log(f'pack {time.time() - t:.1f}s: uv cover', uv_cover(L.data))
    # texel density report: texels per metre (area-weighted median) on the faces the cameras see / the rest
    uv = np.empty(len(L.data.loops) * 2, np.float32); L.data.uv_layers['lm'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 3, 2)
    auv = np.abs((uv[:, 1, 0] - uv[:, 0, 0]) * (uv[:, 2, 1] - uv[:, 0, 1]) - (uv[:, 2, 0] - uv[:, 0, 0]) * (uv[:, 1, 1] - uv[:, 0, 1])) * 0.5
    tpm = np.sqrt(auv * RES * RES / np.maximum(area, 1e-9))
    def wmed(x, w):
        o = np.argsort(x); c = np.cumsum(w[o]); return float(x[o][np.searchsorted(c, c[-1] / 2)]) if len(x) else 0.0
    log(f'texels/m @ {RES}: seen {wmed(tpm[seen], area[seen]):.0f} (near desk {wmed(tpm[imp > 1], area[imp > 1]):.0f}), unseen {wmed(tpm[~seen], area[~seen]):.0f}')
    export_uvs(j, L)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND)
    log('saved', BLEND)

# ---------------------------------------------------------------------------------------------------------------
def export_uvs(j, L):
    me = L.data
    nf = len(me.polygons)
    uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers['lm'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 3, 2)
    src = np.empty(nf, np.int32); me.attributes['src'].data.foreach_get('value', src)
    tri = np.empty(nf, np.int32); me.attributes['tri'].data.foreach_get('value', tri)
    lo, hi = uv.reshape(-1, 2).min(0), uv.reshape(-1, 2).max(0)
    log(f'uv range {lo} {hi}')
    uv = np.clip(uv, 0, 1)
    # texel density report (texels per metre, area weighted) over the faces seen by the cameras
    out = {'version': 1, 'res': RES, 'gamma': GAMMA, 'layers': {}, 'meshes': {}}
    chunks = []; offset = 0
    def push(a):
        nonlocal offset
        a = np.ascontiguousarray(a)
        at = offset; chunks.append(a.tobytes()); offset += a.nbytes
        pad = (-offset) % 4
        if pad: chunks.append(b'\0' * pad); offset += pad
        return at
    order = np.argsort(src, kind='stable')
    bounds = np.searchsorted(src[order], np.arange(len(j['meshes']) + 1))
    splits = 0
    for mi, m in enumerate(j['meshes']):
        fs = order[bounds[mi]:bounds[mi + 1]]
        if len(fs) == 0:
            continue
        I = m['I']
        cv = I[tri[fs]]                      # (k, 3) three vertex ids per corner
        cpos = tri[fs][:, None] * 3 + np.arange(3)[None, :]  # corner position in the (flattened) index buffer
        cuv = np.round(uv[fs] * 65535).astype(np.int64)
        cv = cv.ravel(); cpos = cpos.ravel(); cuv = cuv.reshape(-1, 2)
        key = cv * (1 << 34) + cuv[:, 0] * (1 << 17) + cuv[:, 1]
        uk, first, inv = np.unique(key, return_index=True, return_inverse=True)
        uvert = cv[first]
        # first distinct uv of each vertex keeps the vertex, the others become new vertices
        is_first = np.ones(len(uk), bool); is_first[1:] = uvert[1:] != uvert[:-1]
        nverts = m['verts']
        UV = np.zeros((nverts, 2), np.uint16)
        UV[uvert[is_first]] = cuv[first[is_first]]
        dup_idx = np.nonzero(~is_first)[0]
        new_id = np.full(len(uk), -1, np.int64); new_id[dup_idx] = nverts + np.arange(len(dup_idx))
        dup_src = uvert[dup_idx].astype(np.uint32)
        UV = np.concatenate([UV, cuv[first[dup_idx]].astype(np.uint16)])
        cn = new_id[inv]
        rm = cn >= 0
        remap = np.stack([cpos[rm], cn[rm]], 1).astype(np.uint32)
        splits += len(dup_idx)
        e = {'v': m['vertexCount'], 'i': m['indexCount'], 'inst': m.get('instanced', 0), 'c': m.get('centre'), 'uv': push(UV)}
        if len(dup_idx):
            e['dup'] = [push(dup_src), len(dup_src)]
            e['remap'] = [push(remap), len(remap)]
        e['slots'] = m['litSlots']
        out['meshes'][m['key']] = e
    os.makedirs(OUT, exist_ok=True)
    # gzipped (4 MB -> 1.5 MB); the runtime inflates it with DecompressionStream
    with open(os.path.join(OUT, 'lightmap-uv.bin.gz'), 'wb') as fh:
        fh.write(gzip.compress(b''.join(chunks), 9))
    old_raw = os.path.join(OUT, 'lightmap-uv.bin')
    if os.path.exists(old_raw):
        os.remove(old_raw)
    # keep the layer block of an earlier run (re-bake of single layers)
    jp = os.path.join(OUT, 'lightmap.json')
    if os.path.exists(jp):
        try:
            out['layers'] = json.load(open(jp)).get('layers', {})
        except Exception:
            pass
    json.dump(out, open(jp, 'w'), separators=(',', ':'))
    log(f'uv export: {len(out["meshes"])} meshes, {splits} seam splits, {offset / 1e6:.2f} MB')

# ---------------------------------------------------------------------------------------------------------------
def setup_world(name, colors):
    w = bpy.data.worlds.get(name) or bpy.data.worlds.new(name)
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    mr = nt.nodes.new('ShaderNodeMapRange'); mr.inputs['From Min'].default_value = -1; mr.inputs['From Max'].default_value = 1
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    cr = ramp.color_ramp
    cr.interpolation = 'LINEAR'
    if colors is None:
        cr.elements[0].color = (0, 0, 0, 1); cr.elements[1].color = (0, 0, 0, 1)
    else:
        g, h, z = colors['ground'], colors['horizon'], colors['zenith']
        cr.elements[0].position = 0.0; cr.elements[0].color = (*g, 1)
        cr.elements[1].position = 1.0; cr.elements[1].color = (*z, 1)
        e = cr.elements.new(0.49); e.color = (*g, 1)
        e = cr.elements.new(0.505); e.color = (*h, 1)
        e = cr.elements.new(0.62); e.color = tuple(0.5 * (a + b) for a, b in zip(h, z)) + (1,)
    bg = nt.nodes.new('ShaderNodeBackground')
    out = nt.nodes.new('ShaderNodeOutputWorld')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    nt.links.new(sep.outputs['Z'], mr.inputs['Value'])
    nt.links.new(mr.outputs['Result'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
    return w

def setup_lights(j):
    """-> {'sun': [obj], 'lamp': [...], 'assets': [...]}"""
    col = {'sun': [], 'lamp': [], 'assets': [], 'spot_day': [], 'spot_night': []}
    ws = RIG['window_spot']
    for k in ('day', 'night'):
        d = bpy.data.lights.new('window-' + k, 'SPOT')
        d.energy = 4 * math.pi * ws[k]['cd']
        d.color = hex_lin(ws[k]['color'])
        d.shadow_soft_size = ws['radius']; d.spot_size = 2 * ws['angle']; d.spot_blend = ws['penumbra']
        o = bpy.data.objects.new(d.name, d); bpy.context.scene.collection.objects.link(o)
        o.location = b3(ws['position'])
        dv = Vector(b3(ws['target'])) - o.location
        o.rotation_mode = 'QUATERNION'; o.rotation_quaternion = (-dv).normalized().to_track_quat('Z', 'Y')
        col['spot_' + k].append(o)
    sd = Vector(b3(RIG['sun_dir'])).normalized()
    s = bpy.data.lights.new('sun', 'SUN'); s.energy = RIG['sun_strength']; s.angle = math.radians(RIG['sun_angle_deg'])
    s.color = RIG['sun_color']
    so = bpy.data.objects.new('sun', s); bpy.context.scene.collection.objects.link(so)
    so.rotation_mode = 'QUATERNION'; so.rotation_quaternion = sd.to_track_quat('Z', 'Y')
    col['sun'].append(so)
    for l in j['lights']:
        if not l['assetLight'] or l['type'] not in ('PointLight', 'SpotLight'):
            continue
        lamp = l['item'] == LAMP_ITEM
        cd = RIG['lamp_cd'] if lamp else l['intensity'] * RIG['asset_light_gain']
        if cd <= 0:
            continue
        kind = 'SPOT' if l['type'] == 'SpotLight' else 'POINT'
        d = bpy.data.lights.new(l['name'] or l['type'], kind)
        d.energy = 4 * math.pi * cd
        d.color = tuple(l['color'])
        d.shadow_soft_size = RIG['lamp_radius'] if lamp else (0.03 if kind == 'SPOT' else 0.08)
        if kind == 'SPOT':
            d.spot_size = 2 * l['angle']; d.spot_blend = l['penumbra']
        o = bpy.data.objects.new(d.name, d); bpy.context.scene.collection.objects.link(o)
        o.location = b3(l['position'])
        if kind == 'SPOT' and l['target']:
            dv = Vector(b3(l['target'])) - o.location
            o.rotation_mode = 'QUATERNION'; o.rotation_quaternion = (-dv).normalized().to_track_quat('Z', 'Y')
        col['lamp' if lamp else 'assets'].append(o)
    return col

def denoise(img, nrm, w, h):
    sc = bpy.data.scenes.get('denoise') or bpy.data.scenes.new('denoise')
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.render.resolution_x = w; sc.render.resolution_y = h; sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'OPEN_EXR'
    sc.render.image_settings.color_depth = '32'
    sc.view_settings.view_transform = 'Standard'
    ng = bpy.data.node_groups.get('den')
    if ng: bpy.data.node_groups.remove(ng)
    ng = bpy.data.node_groups.new('den', 'CompositorNodeTree')
    ni = ng.nodes.new('CompositorNodeImage'); ni.image = img
    nn = ng.nodes.new('CompositorNodeImage'); nn.image = nrm
    alb = ng.nodes.new('CompositorNodeRGB'); alb.outputs[0].default_value = (1, 1, 1, 1)
    dn = ng.nodes.new('CompositorNodeDenoise')
    dn.inputs['HDR'].default_value = True
    ng.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    out = ng.nodes.new('NodeGroupOutput')
    ng.links.new(ni.outputs['Image'], dn.inputs['Image'])
    ng.links.new(nn.outputs['Image'], dn.inputs['Normal'])
    ng.links.new(alb.outputs[0], dn.inputs['Albedo'])
    ng.links.new(dn.outputs['Image'], out.inputs[0])
    sc.compositing_node_group = ng
    path = os.path.join(IN, '_denoised.exr')
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=sc.name)
    r = bpy.data.images.load(path, check_existing=False)
    a = np.empty(w * h * 4, np.float32); r.pixels.foreach_get(a)
    bpy.data.images.remove(r)
    return a.reshape(h, w, 4)

def save_jpg(path, rgb01, quality=90):
    h, w = rgb01.shape[:2]
    im = bpy.data.images.new('enc', w, h, alpha=False, float_buffer=False)
    im.colorspace_settings.name = 'Non-Color'
    px = np.ones((h, w, 4), np.float32); px[..., :3] = rgb01
    im.pixels.foreach_set(px.ravel())
    im.filepath_raw = path; im.file_format = 'JPEG'
    im.save(filepath=path, quality=quality)
    bpy.data.images.remove(im)

def downsample(a, f):
    h, w = a.shape[:2]
    return a.reshape(h // f, f, w // f, f, -1).mean((1, 3))

def bake_layers():
    j = load_scene()
    bpy.ops.wm.open_mainfile(filepath=BLEND)
    sc = bpy.context.scene
    L = bpy.data.objects['LIT']
    O = bpy.data.objects['OTHER']
    sc.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'
    prefs.refresh_devices()
    for d in prefs.devices:
        d.use = d.type == 'METAL'
    sc.cycles.device = 'GPU' if any(d.use for d in prefs.devices) else 'CPU'
    sc.cycles.samples = SAMPLES
    sc.cycles.use_adaptive_sampling = False
    sc.cycles.max_bounces = 8; sc.cycles.diffuse_bounces = 5; sc.cycles.glossy_bounces = 2
    sc.cycles.transmission_bounces = 4; sc.cycles.transparent_max_bounces = 8
    sc.cycles.caustics_reflective = False; sc.cycles.caustics_refractive = False
    sc.cycles.sample_clamp_indirect = 8.0
    sc.render.bake.margin = PAD_PX * 2; sc.render.bake.margin_type = 'EXTEND'
    lights = setup_lights(j)
    scaled = lambda c, k: {n: tuple(x * k for x in v) for n, v in c.items()}
    worlds = {'sky_day': setup_world('sky_day', scaled(RIG['sky_day'], RIG['sky_gain'])),
              'sky_night': setup_world('sky_night', scaled(RIG['sky_night'], RIG['night_sky_gain']))}
    worlds[None] = setup_world('black', None)
    # every LIT material gets the bake target node
    node_of = {}
    for m in L.data.materials:
        n = m.node_tree.nodes.new('ShaderNodeTexImage'); n.name = 'BAKE'
        m.node_tree.nodes.active = n
        node_of[m.name] = n
    def bake_into(img, kind='DIFFUSE'):
        for n in node_of.values():
            n.image = img
        for o in sc.objects:
            o.select_set(o == L)
        bpy.context.view_layer.objects.active = L
        if kind == 'DIFFUSE':
            bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, margin=PAD_PX * 2, margin_type='EXTEND', use_clear=True, target='IMAGE_TEXTURES')
        else:
            bpy.ops.object.bake(type='NORMAL', normal_space='OBJECT', margin=PAD_PX * 2, margin_type='EXTEND', use_clear=True, target='IMAGE_TEXTURES')
    nrm_cache = {}
    def normal_img(res):
        if res not in nrm_cache:
            im = bpy.data.images.new(f'nrm{res}', res, res, float_buffer=True)
            s = sc.cycles.samples; sc.cycles.samples = 1
            bake_into(im, 'NORMAL')
            sc.cycles.samples = s
            nrm_cache[res] = im
        return nrm_cache[res]
    meta_path = os.path.join(OUT, 'lightmap.json')
    meta = json.load(open(meta_path))
    times = {}
    for layer in LAYER_LIST:
        cfg = LAYERS[layer]
        res = SRES if layer == 'screens' else RES
        sc.world = worlds[cfg['world']]
        for k in ('sun', 'lamp', 'assets', 'spot_day', 'spot_night'):
            for o in lights[k]:
                o.hide_render = not cfg[k]
        for m in O.data.materials:
            em = m.node_tree.nodes['Principled BSDF'].inputs['Emission Strength']
            em.default_value = RIG['screen_gain'] if (cfg['screens'] and m.get('screen')) else 0.0
        img = bpy.data.images.new(f'bake_{layer}', res, res, float_buffer=True)
        t = time.time()
        bake_into(img)
        times[layer] = time.time() - t
        log(f'{layer}: baked {res}px x {SAMPLES} spp in {times[layer]:.0f}s')
        a = np.empty(res * res * 4, np.float32); img.pixels.foreach_get(a); a = a.reshape(res, res, 4)
        if DENOISE:
            t = time.time()
            a = denoise(img, normal_img(res), res, res)
            log(f'{layer}: denoised in {time.time() - t:.0f}s')
        rgb = np.maximum(a[..., :3], 0)
        # raw float for inspection
        ex = bpy.data.images.new('ex', res, res, float_buffer=True)
        px = np.ones((res, res, 4), np.float32); px[..., :3] = rgb; ex.pixels.foreach_set(px.ravel())
        ex.filepath_raw = os.path.join(IN, f'{layer}.exr'); ex.file_format = 'OPEN_EXR'; ex.save()
        bpy.data.images.remove(ex)
        mx = rgb.max(-1)
        valid = mx > 1e-6
        scale = float(np.percentile(mx[valid], 99.7)) if valid.any() else 1.0
        enc = np.clip(rgb / scale, 0, 1) ** (1 / GAMMA)
        files = {}
        name = f'{layer}.jpg'
        save_jpg(os.path.join(OUT, name), enc, 90)
        files['full'] = name
        if layer != 'screens' and res >= 4096:
            name2 = f'{layer}-2k.jpg'
            save_jpg(os.path.join(OUT, name2), np.clip(downsample(rgb, res // 2048) / scale, 0, 1) ** (1 / GAMMA), 90)
            files['half'] = name2
        meta['layers'][layer] = {'file': files['full'], 'half': files.get('half'), 'res': res, 'scale': scale, 'gamma': GAMMA,
                                 'samples': SAMPLES, 'seconds': round(times[layer])}
        log(f'{layer}: scale {scale:.4f}, median {float(np.median(mx[valid])):.4f}, black texels {(~valid).mean() * 100:.1f}%')
        bpy.data.images.remove(img)
    meta['rig'] = RIG
    json.dump(meta, open(meta_path, 'w'), separators=(',', ':'))
    log('done', {k: round(v) for k, v in times.items()})

if STAGE in ('all', 'prep'):
    prep()
if STAGE in ('all', 'bake'):
    bake_layers()
