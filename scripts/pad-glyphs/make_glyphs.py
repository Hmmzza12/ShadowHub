"""Builds SHADOW HUB's controller glyphs from Kenney's Input Prompts (CC0).

Kenney's buttons are one solid shape with the symbol cut out. Ours keep Kenney's exact geometry
but draw a dark button body with a light edge and the symbol in the device's own colour (D27,
updated 2026-11-05). D-pads, sticks and PlayStation Options/Create are drawn as light icons.
"""
import os
import re
import sys

src = sys.argv[1]
out = sys.argv[2]

BODY = '#1E1F24'
EDGE = '#6B6D74'
LIGHT = '#ECEDEF'

PS = os.path.join(src, 'PlayStation Series', 'Vector')
XB = os.path.join(src, 'Xbox Series', 'Vector')

DS4 = {'south': '#6F9BFF', 'east': '#FF6666', 'west': '#FF69F8', 'north': '#40E2A0'}
XBOX = {'south': '#7DB700', 'east': '#EF4E29', 'west': '#009FEB', 'north': '#FEB504'}

ps_common = {
    'leftBumper': ('playstation_trigger_l1.svg', 'button', LIGHT),
    'rightBumper': ('playstation_trigger_r1.svg', 'button', LIGHT),
    'leftTrigger': ('playstation_trigger_l2.svg', 'button', LIGHT),
    'rightTrigger': ('playstation_trigger_r2.svg', 'button', LIGHT),
    'dpad': ('playstation_dpad.svg', 'icon', LIGHT),
    'leftStick': ('playstation_stick_l.svg', 'icon', LIGHT),
}
faces = {
    'south': 'playstation_button_cross.svg',
    'east': 'playstation_button_circle.svg',
    'west': 'playstation_button_square.svg',
    'north': 'playstation_button_triangle.svg',
}
models = {
    'dualsense': (PS, {
        **{role: (file, 'button', LIGHT) for role, file in faces.items()},
        **ps_common,
        'view': ('playstation5_button_create.svg', 'icon', LIGHT),
        'menu': ('playstation5_button_options.svg', 'icon', LIGHT),
    }),
    'dualshock4': (PS, {
        **{role: (file, 'button', DS4[role]) for role, file in faces.items()},
        **ps_common,
        'view': ('playstation4_button_share.svg', 'icon', LIGHT),
        'menu': ('playstation4_button_options.svg', 'icon', LIGHT),
    }),
    'xbox': (XB, {
        'south': ('xbox_button_a.svg', 'button', XBOX['south']),
        'east': ('xbox_button_b.svg', 'button', XBOX['east']),
        'west': ('xbox_button_x.svg', 'button', XBOX['west']),
        'north': ('xbox_button_y.svg', 'button', XBOX['north']),
        'leftBumper': ('xbox_lb.svg', 'button', LIGHT),
        'rightBumper': ('xbox_rb.svg', 'button', LIGHT),
        'leftTrigger': ('xbox_lt.svg', 'button', LIGHT),
        'rightTrigger': ('xbox_rt.svg', 'button', LIGHT),
        'view': ('xbox_button_view.svg', 'button', LIGHT),
        'menu': ('xbox_button_menu.svg', 'button', LIGHT),
        'dpad': ('xbox_dpad.svg', 'icon', LIGHT),
        'leftStick': ('xbox_stick_l.svg', 'icon', LIGHT),
    }),
}


def subpaths(d):
    parts = re.split(r'(?=M)', d.strip())
    return [p.strip() for p in parts if p.strip()]


def bbox(path):
    numbers = [float(n) for n in re.findall(r'-?\d+(?:\.\d+)?', path)]
    xs, ys = numbers[0::2], numbers[1::2]
    return min(xs), min(ys), max(xs), max(ys)


def area(box):
    return (box[2] - box[0]) * (box[3] - box[1])


def paths_of(file):
    text = open(file, encoding='utf-8').read()
    return re.findall(r'<path[^>]* d="([^"]+)"', text)


def build(file, mode, color):
    ds = paths_of(file)
    if mode == 'icon':
        body = ''.join(
            f'<path fill="{color}" fill-rule="evenodd" d="{d}"/>' for d in ds
        )
        return body
    parts = [p for d in ds for p in subpaths(d)]
    boxes = [bbox(p) for p in parts]
    body_index = max(range(len(parts)), key=lambda i: area(boxes[i]))
    body = parts[body_index]
    symbol = ' '.join(p for i, p in enumerate(parts) if i != body_index)
    return (
        f'<path fill="{BODY}" stroke="{EDGE}" stroke-width="2.5" d="{body}"/>'
        f'<path fill="{color}" fill-rule="evenodd" d="{symbol}"/>'
    )


written = []
for model, (folder, roles) in models.items():
    os.makedirs(os.path.join(out, model), exist_ok=True)
    for role, (name, mode, color) in roles.items():
        inner = build(os.path.join(folder, name), mode, color)
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="6 6 52 52">'
            f'<!-- From Kenney Input Prompts 1.5A ({name}), CC0. Recoloured for SHADOW HUB. -->'
            f'{inner}</svg>\n'
        )
        path = os.path.join(out, model, f'{role}.svg')
        open(path, 'w', encoding='utf-8', newline='\n').write(svg)
        written.append(f'{model}/{role}.svg <- {name}')
print('\n'.join(written))
