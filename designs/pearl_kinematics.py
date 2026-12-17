"""Pearl watch winder: axis spec and kinematics, checked before any geometry.

Body frame = Sculta frame of the cube in SHELF mode: X left-right, Y depth (+Y into the cube),
Z up. The window is on the front face, so its outward normal is -Y.
DRAWER mode = the same cube turned -90 deg about X, so the window looks up (world +Z).

The user's spec (written in Fusion axes, Y up) maps to Sculta like this:
  shelf : wind about X,  open/close about the vertical axis (Fusion y = Sculta body Z)
  drawer: open/close about the same body axis, wind about a horizontal axis
Every concept must satisfy, in BOTH installs and with no mode switch:
  1. the winding axis is horizontal (|axis . gravity| ~ 0) and lies in the dial plane's normal,
  2. while winding closed, the watch opening never faces the window,
  3. one open/close motion brings the watch dial to face the window.
"""
from math import cos, sin, pi, isclose


def rot(axis, a, v):
    """Rodrigues rotation of v about unit axis by angle a."""
    ax, ay, az = axis
    x, y, z = v
    c, s = cos(a), sin(a)
    d = ax*x + ay*y + az*z
    cx, cy, cz = ay*z - az*y, az*x - ax*z, ax*y - ay*x
    return (x*c + cx*s + ax*d*(1-c), y*c + cy*s + ay*d*(1-c), z*c + cz*s + az*d*(1-c))


def dot(a, b):
    return sum(p*q for p, q in zip(a, b))


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
WINDOW = (0, -1, 0)                       # outward normal of the window, body frame
INSTALL = {"shelf": 0.0, "drawer": -pi/2}  # cube rotation about X
GRAVITY_UP = (0, 0, 1)                    # world


def to_world(v, install):
    return rot(X, INSTALL[install], v)


def gimbal(dial0, open_angle, spin):
    """Concepts A and C: turntable about body Z (open/close), spindle about the turntable's X."""
    spindle = rot(Z, open_angle, X)
    return rot(Z, open_angle, rot(X, spin, dial0)), spindle


def cup(dial0, open_angle, spin):
    """Concept C: the spindle lies along the dial normal (body Y at turntable 0)."""
    spindle = rot(Z, open_angle, Y)
    return rot(Z, open_angle, rot(Y, spin, dial0)), spindle


def check(name, dial0, closed, opened, spindle_of):
    for install in INSTALL:
        # winding: spindle horizontal, dial normal parallel to spindle, opening never at the window
        for k in range(361):
            spin = k*pi/180
            dial, spindle = spindle_of(dial0, closed[install], spin)
            assert abs(dot(to_world(spindle, install), GRAVITY_UP)) < 1e-9, (name, install, "axis not horizontal")
            assert isclose(abs(dot(dial, spindle)), 1, abs_tol=1e-9), (name, install, "dial not normal to axis")
            assert dot(dial, WINDOW) < 1e-9, (name, install, "opening faces the window while winding")
        # open: dial faces the window
        dial, _ = spindle_of(dial0, opened[install], 0)
        assert isclose(dot(dial, WINDOW), 1, abs_tol=1e-9), (name, install, "not presented when open")
    print(f"{name}: wind axis horizontal and hidden-while-winding in shelf and drawer; open presents the dial.")


if __name__ == "__main__":
    # A  gimbal: watch dial points along +X when closed (faces the side wall), winds about X,
    #    turntable -90 deg about body Z turns the dial to the window. Same commands in both installs.
    check("A gimbal", X, {"shelf": 0, "drawer": 0}, {"shelf": -pi/2, "drawer": -pi/2}, gimbal)
    # B  free ball on omni wheels: any body axis can be commanded, so it reproduces A exactly
    #    (closed winding about X, open = 90 deg about body Z). Same check, no axles needed.
    check("B omni ball", X, {"shelf": 0, "drawer": 0}, {"shelf": -pi/2, "drawer": -pi/2}, gimbal)
    # C  half-pearl cup: dial along the spindle; shelf closed = dome to the window (dial +Y), winding
    #    about Y is horizontal; drawer closed = turntable 90 deg so the spindle lies along X.
    check("C half-pearl", Y, {"shelf": 0, "drawer": pi/2}, {"shelf": pi, "drawer": pi}, cup)
