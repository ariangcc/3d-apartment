"""
build_props.py: procedurally builds three stylized props (mug, potted plant, round bird)
in the same "chunky + bevelled + flat colour" language as the web demo (src/estilo/), and exports them as glTF.

How to run (Blender 4.x, no UI):
    blender -b -P blender/build_props.py
    blender -b -P blender/build_props.py -- --out public/estilo/props.glb     (optional custom output)

Output: public/estilo/props.glb, containing nodes "Taza", "Maceta" and "Chispa" (the bird).

Why it is built this way (glTF export rules):
  - Only Principled BSDF (base colour, roughness, metallic, emission) plus image textures and
    colour attributes export to glTF. Shader to RGB, Color Ramp-on-lighting and other EEVEE toon tricks do NOT
    export, so the toon ramp, rim light and outlines live in three.js (src/estilo/toon.js), not here.
  - The "painted" gradient is baked into a colour attribute (COLOR_0): darker at the base, lighter at the top,
    multiplied into Base Color. In three.js: MeshToonMaterial({ vertexColors: true, gradientMap }).
  - Bevel modifiers are applied on export (export_apply=True), so the soft edges become real geometry,
    which is also what the inverted-hull outline needs.

NOTE: written without a local Blender install, so it has NOT been run. Treat it as a starting point;
the API calls are standard bpy for 4.0-4.2.
"""
import os
import sys
import math
import bpy
import bmesh
from mathutils import Vector

# ---------- output path ----------
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
here = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()
out = os.path.join(here, "..", "public", "estilo", "props.glb")
if "--out" in argv:
    out = os.path.abspath(argv[argv.index("--out") + 1])
os.makedirs(os.path.dirname(out), exist_ok=True)

# ---------- clean scene ----------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.scale_length = 1.0

PALETTE = {
    "mug": (0.95, 0.27, 0.23), "mug_band": (1.0, 0.95, 0.86), "coffee": (0.42, 0.23, 0.12),
    "pot": (0.94, 0.48, 0.23), "pot_band": (0.18, 0.49, 0.94), "soil": (0.35, 0.2, 0.13), "leaf": (0.33, 0.79, 0.29),
    "petal": (1.0, 0.49, 0.73), "bird": (0.13, 0.71, 0.88), "belly": (1.0, 0.95, 0.84), "beak": (1.0, 0.6, 0.12),
    "eye": (0.1, 0.08, 0.19), "cheek": (1.0, 0.48, 0.66),
}


def srgb_to_linear(c):
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c)


def material(name, rgb, rough=0.55, emission=None, gradient=True):
    """Principled BSDF with an optional colour-attribute multiply (exports as baseColorFactor * COLOR_0)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*srgb_to_linear(rgb), 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = 0.0
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*srgb_to_linear(emission), 1)
        bsdf.inputs["Emission Strength"].default_value = 2.0
    if gradient:
        attr = nt.nodes.new("ShaderNodeVertexColor")
        attr.layer_name = "Col"
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        mix.inputs[6].default_value = (*srgb_to_linear(rgb), 1)  # A
        nt.links.new(attr.outputs["Color"], mix.inputs[7])         # B
        nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    return m


def finish(obj, mat, bevel=0.004, segments=3, gradient=(0.78, 1.0)):
    """Assign material, add a bevel + weighted normals, smooth shade, bake a vertical gradient into 'Col'."""
    obj.data.materials.append(mat)
    if bevel:
        b = obj.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = segments
        b.limit_method = "ANGLE"
        b.angle_limit = math.radians(35)
        b.harden_normals = True
    obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL").keep_sharp = True
    for p in obj.data.polygons:
        p.use_smooth = True
    # vertical gradient (the "hand-painted" darkening towards the base, cheap AO)
    me = obj.data
    if "Col" not in me.color_attributes:
        me.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
    col = me.color_attributes["Col"]
    zs = [v.co.z for v in me.vertices]
    z0, z1 = min(zs), max(zs)
    for li, loop in enumerate(me.loops):
        z = me.vertices[loop.vertex_index].co.z
        k = 0 if z1 == z0 else (z - z0) / (z1 - z0)
        g = gradient[0] + (gradient[1] - gradient[0]) * (k * k * (3 - 2 * k))
        col.data[li].color = (g, g, g, 1)
    return obj


def lathe(name, profile, segs=40):
    """Revolve (radius, height) points around Z, like THREE.LatheGeometry."""
    bm = bmesh.new()
    rings = []
    for (r, z) in profile:
        ring = []
        for i in range(segs):
            a = 2 * math.pi * i / segs
            ring.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            try:
                bm.faces.new((a[i], a[j], b[j], b[i]))
            except ValueError:
                pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def prim(kind, name, **kw):
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(**kw)
    ob = bpy.context.active_object
    ob.name = name
    return ob


def parent(child, par):
    child.parent = par
    return child


# ---------- 1. mug ----------
mug_root = bpy.data.objects.new("Taza", None)
bpy.context.collection.objects.link(mug_root)
mug = lathe("Taza_cuerpo", [(0, 0), (0.05, 0), (0.058, 0.008), (0.062, 0.03), (0.062, 0.1), (0.058, 0.108),
                            (0.052, 0.104), (0.052, 0.012), (0, 0.012)])
finish(mug, material("M_taza", PALETTE["mug"], rough=0.25), bevel=0)
parent(mug, mug_root)
band = prim("cylinder", "Taza_franja", radius=0.0625, depth=0.022, vertices=40, location=(0, 0, 0.06))
finish(band, material("M_taza_franja", PALETTE["mug_band"], rough=0.3, gradient=False), bevel=0.002)
parent(band, mug_root)
handle = prim("torus", "Taza_asa", major_radius=0.032, minor_radius=0.012, location=(0.066, 0, 0.055),
              rotation=(math.pi / 2, 0, 0))
finish(handle, mug.data.materials[0], bevel=0)
parent(handle, mug_root)
coffee = prim("cylinder", "Taza_cafe", radius=0.052, depth=0.004, vertices=40, location=(0, 0, 0.088))
finish(coffee, material("M_cafe", PALETTE["coffee"], rough=0.15, gradient=False), bevel=0)
parent(coffee, mug_root)

# ---------- 2. potted plant ----------
plant_root = bpy.data.objects.new("Maceta", None)
bpy.context.collection.objects.link(plant_root)
plant_root.location = (0.4, 0, 0)
pot = lathe("Maceta_cuerpo", [(0, 0), (0.06, 0), (0.068, 0.006), (0.082, 0.11), (0.097, 0.112), (0.1, 0.122),
                              (0.097, 0.15), (0.085, 0.152), (0.08, 0.13), (0, 0.13)])
finish(pot, material("M_maceta", PALETTE["pot"], rough=0.8), bevel=0, gradient=(0.7, 1.0))
parent(pot, plant_root)
pband = prim("cylinder", "Maceta_franja", radius=0.101, depth=0.022, vertices=40, location=(0, 0, 0.128))
finish(pband, material("M_maceta_franja", PALETTE["pot_band"], rough=0.5, gradient=False), bevel=0.002)
parent(pband, plant_root)
soil = prim("cylinder", "Tierra", radius=0.084, depth=0.01, vertices=30, location=(0, 0, 0.14))
finish(soil, material("M_tierra", PALETTE["soil"], rough=1.0, gradient=False), bevel=0)
parent(soil, plant_root)
leaf_mat = material("M_hoja", PALETTE["leaf"], rough=0.45)
for i, (a, z, tilt) in enumerate([(0, 0.17, 0.55), (2.2, 0.19, 0.5), (4.2, 0.18, 0.6), (1.1, 0.23, 0.9),
                                  (3.3, 0.24, 0.85), (5.3, 0.235, 0.95)]):
    leaf = prim("uv_sphere", f"Hoja_{i}", segments=22, ring_count=14, radius=1)
    leaf.scale = (0.05, 0.085, 0.016)
    bpy.ops.object.transform_apply(scale=True)
    for v in leaf.data.vertices:  # pivot at the leaf base
        v.co.y += 0.085
    finish(leaf, leaf_mat, bevel=0, gradient=(0.75, 1.0))
    leaf.rotation_euler = (tilt, 0, a)
    leaf.location = (0, 0, z)
    parent(leaf, plant_root)
flower = prim("uv_sphere", "Flor", segments=18, ring_count=12, radius=0.026, location=(0, 0, 0.335))
finish(flower, material("M_flor", PALETTE["petal"], rough=0.4, gradient=False), bevel=0)
parent(flower, plant_root)

# ---------- 3. bird "Chispa" ----------
bird_root = bpy.data.objects.new("Chispa", None)
bpy.context.collection.objects.link(bird_root)
bird_root.location = (-0.4, 0, 0)
body = prim("uv_sphere", "Chispa_cuerpo", segments=32, ring_count=20, radius=1, location=(0, 0, 0.078))
body.scale = (0.072, 0.066, 0.07)
finish(body, material("M_chispa", PALETTE["bird"], rough=0.5), bevel=0, gradient=(0.72, 1.0))
parent(body, bird_root)
belly = prim("uv_sphere", "Chispa_panza", segments=24, ring_count=16, radius=1, location=(0, -0.042, 0.062))
belly.scale = (0.054, 0.032, 0.05)
finish(belly, material("M_panza", PALETTE["belly"], rough=0.6, gradient=False), bevel=0)
parent(belly, bird_root)
beak = prim("cone", "Chispa_pico", radius1=0.017, depth=0.032, vertices=16, location=(0, -0.074, 0.086),
            rotation=(math.pi / 2, 0, 0))
finish(beak, material("M_pico", PALETTE["beak"], rough=0.3, gradient=False), bevel=0.002)
parent(beak, bird_root)
eye_mat = material("M_ojo", PALETTE["eye"], rough=0.1, gradient=False)
cheek_mat = material("M_mejilla", PALETTE["cheek"], rough=0.7, gradient=False)
for s in (-1, 1):
    eye = prim("uv_sphere", f"Chispa_ojo_{'LR'[s > 0]}", segments=16, ring_count=12, radius=0.011,
               location=(s * 0.03, -0.058, 0.1))
    eye.scale = (1, 0.6, 1.4)
    finish(eye, eye_mat, bevel=0)
    parent(eye, bird_root)
    cheek = prim("uv_sphere", f"Chispa_mejilla_{'LR'[s > 0]}", segments=14, ring_count=10, radius=0.013,
                 location=(s * 0.047, -0.046, 0.078))
    cheek.scale = (1, 0.35, 0.6)
    finish(cheek, cheek_mat, bevel=0)
    parent(cheek, bird_root)
    wing = prim("uv_sphere", f"Chispa_ala_{'LR'[s > 0]}", segments=18, ring_count=12, radius=1,
                location=(s * 0.068, 0.005, 0.068))
    wing.scale = (0.014, 0.048, 0.042)
    finish(wing, body.data.materials[0], bevel=0)
    parent(wing, bird_root)
tail = prim("cube", "Chispa_cola", size=1, location=(0, 0.075, 0.06), rotation=(-0.6, 0, 0))
tail.scale = (0.045, 0.055, 0.012)
bpy.ops.object.transform_apply(scale=True)
finish(tail, body.data.materials[0], bevel=0.005, segments=3)
parent(tail, bird_root)

# ---------- simple idle animation on the bird: "breathing" squash & stretch (exports as a glTF animation) ----------
scene.render.fps = 30
for f, sz in [(1, 1.0), (16, 1.035), (31, 1.0)]:
    xy = 1 / math.sqrt(sz)  # keep volume
    bird_root.scale = (xy, xy, sz)
    bird_root.keyframe_insert("scale", frame=f)
scene.frame_start, scene.frame_end = 1, 31

# ---------- export ----------
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format="GLB",
    export_apply=True,          # bake bevel / weighted-normal modifiers into the mesh
    export_yup=True,
    export_animations=True,
    export_materials="EXPORT",
)
print(f"[build_props] wrote {out}")
