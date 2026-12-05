"""
Neon Nightfall Pinball: Blender source for the table part sprites (flipper bats, pop-bumper caps).

Run headless from the repo root (Blender 4.2+ / 5.x, EEVEE):
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P assets/blender/build_parts.py

It rebuilds assets/blender/table-parts.blend from scratch and renders transparent WebP sprites into public/art/:
    flipper-left-body.webp / flipper-left-rubber.webp   (and -right-): 824 x 160, 40 px per world unit,
        pivot at px (80, 80); local +x runs from the pivot to the tip. The rubber is neutral light grey so the
        renderer can tint it (zone colour, white when held).
    bumper-cap-unlit.webp / bumper-cap-lit.webp: 512 x 512 (printed 56K decal on the glass), spans constants.BUMPER radius x 2 + margin
        (same span as textures.ts bakeBumperCap). Untinted metal; the renderer colours it with a glow on top.

Units: 1 Blender unit = 1 world unit of the game. Dimensions mirror src/constants.ts (FLIPPER, BUMPER).
Lighting matches the game's single light rig: key light from the top left of the screen (SHADOW = 0.55, 0.95).
"""
import math
import os

import bpy

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'art')
BLEND = os.path.join(REPO, 'assets', 'blender', 'table-parts.blend')

# --- game dimensions (src/constants.ts) ---
FL_LEN, FL_R = 18.0, 1.4
FL_TIP_R = FL_R * 0.6
REST = 0.559  # left flipper rest angle (rad); the right one is pi - REST
BUMPER_R = 5.5
CAP_PX = 512
CAP_SPAN = BUMPER_R * 2 * 128 / 126  # same world span as textures.ts bakeBumperCap (256 px, 2 px margin)
KEY = (-0.5, -0.86)  # screen-space direction the key light comes FROM (x right, y down)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'BLENDER_EEVEE'
    s.render.film_transparent = True
    s.render.image_settings.file_format = 'WEBP'
    s.render.image_settings.color_mode = 'RGBA'
    s.render.image_settings.quality = 92
    s.view_settings.view_transform = 'Standard'
    s.render.resolution_percentage = 100
    try:
        s.eevee.taa_render_samples = 64
    except AttributeError:
        pass
    world = bpy.data.worlds.new('Cabinet')
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes.get('Background')
    # a dim cool cabinet interior with a bright band overhead: gives chrome something to reflect
    grad = nt.nodes.new('ShaderNodeTexGradient')
    grad.gradient_type = 'SPHERICAL'
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (0.02, 0.022, 0.03, 1)
    ramp.color_ramp.elements[1].position = 0.55
    ramp.color_ramp.elements[1].color = (0.9, 0.95, 1.0, 1)
    coord = nt.nodes.new('ShaderNodeTexCoord')
    nt.links.new(coord.outputs['Generated'], grad.inputs['Vector'])
    nt.links.new(grad.outputs['Fac'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
    bg.inputs['Strength'].default_value = 0.8
    s.world = world
    return s


def material(name, color, metallic=0.0, rough=0.4, coat=0.0, emit=None, emit_strength=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Metallic'].default_value = metallic
    p.inputs['Roughness'].default_value = rough
    for key in ('Coat Weight', 'Clearcoat'):
        if key in p.inputs:
            p.inputs[key].default_value = coat
            break
    if emit is not None:
        for key in ('Emission Color', 'Emission'):
            if key in p.inputs:
                p.inputs[key].default_value = (*emit, 1)
                break
        p.inputs['Emission Strength'].default_value = emit_strength
    if alpha < 1:
        p.inputs['Alpha'].default_value = alpha
        try:
            m.surface_render_method = 'BLENDED'
        except AttributeError:
            m.blend_method = 'BLEND'
    return m


def sun(name, direction_from, elevation_deg, strength, color=(1, 1, 1)):
    """direction_from: (x, y) in Blender XY the light comes from; elevation above the table."""
    d = bpy.data.lights.new(name, 'SUN')
    d.energy = strength
    d.color = color
    d.angle = math.radians(6)
    o = bpy.data.objects.new(name, d)
    bpy.context.collection.objects.link(o)
    az = math.atan2(direction_from[1], direction_from[0])
    el = math.radians(elevation_deg)
    # a sun points along its local -Z: aim it from (az, el) toward the origin
    v = (-math.cos(el) * math.cos(az), -math.cos(el) * math.sin(az), -math.sin(el))
    o.rotation_euler = vec_to_euler(v)
    return o


def vec_to_euler(v):
    from mathutils import Vector
    return Vector(v).to_track_quat('-Z', 'Y').to_euler()


def camera(cx, cy, ortho, w, h):
    c = bpy.data.cameras.new('Cam')
    c.type = 'ORTHO'
    c.ortho_scale = ortho
    o = bpy.data.objects.new('Cam', c)
    o.location = (cx, cy, 40)
    bpy.context.collection.objects.link(o)
    s = bpy.context.scene
    s.camera = o
    s.render.resolution_x = w
    s.render.resolution_y = h
    return o


def key_from_local(theta):
    """Screen key-light direction expressed in a part's local frame rotated by theta, as Blender XY (y up)."""
    kx, ky = KEY
    c, s = math.cos(-theta), math.sin(-theta)
    lx, ly = c * kx - s * ky, s * kx + c * ky
    return (lx, -ly)  # local y points down on screen; Blender y points up


def bat_outline(grow, steps=24):
    """Same outline as PixiPinballRenderer.bat(): pivot circle r, tip circle tipR, joined by tangents. Blender XY."""
    r, tr, tip = FL_R + grow, FL_TIP_R + grow, FL_LEN - FL_TIP_R
    pts = [(0.0, r), (tip, tr)]  # Blender y = -local y: top edge first
    for i in range(1, steps):
        a = math.pi / 2 - math.pi * i / steps
        pts.append((tip + tr * math.cos(a), tr * math.sin(a)))
    pts.append((tip, -tr))
    pts.append((0.0, -r))
    for i in range(1, steps):
        a = -math.pi / 2 - math.pi * i / steps
        pts.append((r * math.cos(a), r * math.sin(a)))
    return pts


def poly_curve(name, pts, closed, extrude=0.0, bevel=0.0, bevel_res=4, fill=True):
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '2D' if fill else '3D'
    if fill:
        cu.fill_mode = 'BOTH'
    cu.extrude = extrude
    cu.bevel_depth = bevel
    cu.bevel_resolution = bevel_res
    sp = cu.splines.new('POLY')
    sp.points.add(len(pts) - 1)
    for p, (x, y) in zip(sp.points, pts):
        p.co = (x, y, 0, 1)
    sp.use_cyclic_u = closed
    o = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(o)
    return o


def render(path):
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print('wrote', path)


def build_flipper(side):
    theta = REST if side == 'left' else math.pi - REST
    col = bpy.data.collections.new(f'flipper-{side}')
    bpy.context.scene.collection.children.link(col)
    layer = bpy.context.view_layer.layer_collection.children[col.name]
    bpy.context.view_layer.active_layer_collection = layer

    pearl = material('Pearl', (0.9, 0.92, 0.97), rough=0.22, coat=1.0)
    rubber_m = material('Rubber', (0.82, 0.82, 0.84), rough=0.5)
    chrome = material('Chrome', (0.85, 0.87, 0.92), metallic=1.0, rough=0.38)

    # pearl plastic bat: the inner body (Pixi grow -0.32), extruded with a rounded bevel
    body = poly_curve(f'{side}-body', bat_outline(-0.32), True, extrude=0.45, bevel=0.32, bevel_res=5)
    body.data.materials.append(pearl)
    body.location.z = 0.6
    # moulded ridge along the top of the bat
    ridge = poly_curve(f'{side}-ridge', [(0.9, 0.0), (FL_LEN - 1.6, 0.0)], False, bevel=0.22, bevel_res=4, fill=False)
    ridge.data.materials.append(pearl)
    ridge.location.z = 1.38
    # chrome pivot screw
    bpy.ops.mesh.primitive_cylinder_add(radius=0.75, depth=0.5, location=(0, 0, 1.45), vertices=48)
    screw = bpy.context.active_object
    screw.data.materials.append(chrome)
    bpy.ops.object.shade_smooth()
    bpy.ops.mesh.primitive_cylinder_add(radius=0.12, depth=0.6, location=(0, 0, 1.5), vertices=16)
    slot = bpy.context.active_object
    slot.scale = (5.0, 1.0, 1.0)
    slot.data.materials.append(material('Slot', (0.05, 0.05, 0.06), rough=0.6))
    # rubber ring: a round tube along the outline (centre line half way between body and the outer edge)
    rub = poly_curve(f'{side}-rubber', bat_outline(-0.13) + [bat_outline(-0.13)[0]], True, bevel=0.2, bevel_res=4, fill=False)
    rub.data.materials.append(rubber_m)
    rub.location.z = 0.45

    lights = [sun(f'{side}-key', key_from_local(theta), 48, 3.2), sun(f'{side}-fill', tuple(-v for v in key_from_local(theta)), 30, 0.5, (0.75, 0.85, 1.0)),
              sun(f'{side}-top', (0, 0.01), 88, 0.9)]
    camera(8.3, 0.0, 20.6, 824, 160)

    body_parts = [body, ridge, screw, slot]
    for o in body_parts:
        o.hide_render = False
    rub.hide_render = True
    render(os.path.join(OUT, f'flipper-{side}-body.webp'))
    for o in body_parts:
        o.hide_render = True
    rub.hide_render = False
    # the body still occludes the inner half of the rubber
    body.hide_render = False
    body.is_holdout = True
    render(os.path.join(OUT, f'flipper-{side}-rubber.webp'))
    body.is_holdout = False
    for o in body_parts:
        o.hide_render = False
    for lo in lights:
        lo.hide_render = True
    layer.exclude = True


def build_bumper(lit):
    name = 'lit' if lit else 'unlit'
    col = bpy.data.collections.new(f'bumper-{name}')
    bpy.context.scene.collection.children.link(col)
    layer = bpy.context.view_layer.layer_collection.children[col.name]
    bpy.context.view_layer.active_layer_collection = layer

    steel = material('BrushedSteel', (0.78, 0.8, 0.86), metallic=1.0, rough=0.28)
    dark = material('Gunmetal', (0.12, 0.13, 0.16), metallic=1.0, rough=0.35)
    R, inner = BUMPER_R - 0.08, (BUMPER_R - 0.08) * 0.62
    # metal skirt ring: lathe a rounded profile (torus-like) between inner and R
    bpy.ops.mesh.primitive_torus_add(major_radius=(R + inner) / 2, minor_radius=(R - inner) / 2, major_segments=96, minor_segments=24,
                                     location=(0, 0, 0.8))
    ring = bpy.context.active_object
    ring.scale.z = 0.45
    ring.data.materials.append(steel)
    bpy.ops.object.shade_smooth()
    # dark step down into the glass
    bpy.ops.mesh.primitive_cylinder_add(radius=inner + 0.15, depth=0.6, location=(0, 0, 0.75), vertices=96)
    step = bpy.context.active_object
    step.data.materials.append(dark)
    # glass dome over the LED core
    if lit:
        glass = material('GlassLit', (1, 1, 1), rough=0.1, emit=(1, 1, 1), emit_strength=6.0)
    else:
        glass = material('GlassSmoke', (0.06, 0.07, 0.09), rough=0.06, coat=1.0)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=inner, segments=96, ring_count=48, location=(0, 0, 0.9))
    dome = bpy.context.active_object
    dome.scale.z = 0.38
    dome.data.materials.append(glass)
    bpy.ops.object.shade_smooth()
    # LED ring under the glass
    bpy.ops.mesh.primitive_torus_add(major_radius=inner * 0.55, minor_radius=0.12, major_segments=96, minor_segments=12, location=(0, 0, 1.12))
    led = bpy.context.active_object
    led.data.materials.append(material('LED', (1, 1, 1), emit=(1, 1, 1), emit_strength=4.0 if lit else 0.15))
    # four chrome posts on the skirt
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.32, location=((R + inner) / 2 * math.cos(a), (R + inner) / 2 * math.sin(a), 1.12))
        bpy.context.active_object.data.materials.append(material('Post', (0.95, 0.96, 1.0), metallic=1.0, rough=0.1))
        bpy.ops.object.shade_smooth()

    # printed "56K" decal on the glass: pale ink over the smoked glass, dark ink silhouetted when the core is lit
    font_path = '/System/Library/Fonts/Supplemental/Arial Black.ttf'
    cu = bpy.data.curves.new(f'label-{name}', 'FONT')
    cu.body = '56K'
    if os.path.exists(font_path):
        cu.font = bpy.data.fonts.load(font_path)
    cu.size = 1.45
    cu.align_x = 'CENTER'
    cu.align_y = 'CENTER'
    cu.extrude = 0.02
    label = bpy.data.objects.new(f'label-{name}', cu)
    label.location = (0, -0.95, 0.9 + inner * 0.38 - 0.02)  # below the dome's top highlight
    bpy.context.collection.objects.link(label)
    ink = material('InkDark', (0.04, 0.04, 0.05), rough=0.5) if lit else material('InkPale', (0.85, 0.87, 0.92), rough=0.35, emit=(0.8, 0.85, 1.0), emit_strength=0.35)
    label.data.materials.append(ink)

    kx, ky = KEY
    lights = [sun(f'b{name}-key', (kx, -ky), 50, 3.0), sun(f'b{name}-fill', (-kx, ky), 30, 0.4, (0.75, 0.85, 1.0)),
              sun(f'b{name}-top', (0, 0.01), 88, 0.8)]
    camera(0, 0, CAP_SPAN, CAP_PX, CAP_PX)
    render(os.path.join(OUT, f'bumper-cap-{name}.webp'))
    for lo in lights:
        lo.hide_render = True
    layer.exclude = True


if __name__ == '__main__':
    reset()
    os.makedirs(OUT, exist_ok=True)
    build_flipper('left')
    build_flipper('right')
    build_bumper(False)
    build_bumper(True)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND)
    print('saved', BLEND)
