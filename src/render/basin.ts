import * as THREE from 'three/webgpu';

// Sim grid: 64 cells across the normalized [0,1] domain. The MLS-MPM wall guard
// band puts the fluid's inner faces at 2/64 (floor + walls) and 62/64 (walls),
// so the basin mesh interior must align exactly with those planes.
const CELL = 1 / 64;
const INNER_MIN = 2 * CELL; // inner wall/floor face
const INNER_MAX = 62 * CELL; // inner wall face (x/z)
const WALL_T = 0.045; // slab thickness
const WALL_TOP = 0.5; // open-top tub; sim ceiling is far above the oil line

/** Fryer basin: open-top rectangular tub of thin metallic slabs (floor + 4 walls). */
export function createBasin(): THREE.Group {
  const group = new THREE.Group();
  const material = new THREE.MeshStandardNodeMaterial({
    color: 0x9aa0a8,
    metalness: 0.55,
    roughness: 0.4,
  });

  const inner = INNER_MAX - INNER_MIN;
  const outer = inner + 2 * WALL_T;
  const wallBottom = INNER_MIN - WALL_T;
  const wallHeight = WALL_TOP - wallBottom;
  const wallCenterY = (WALL_TOP + wallBottom) / 2;

  const floor = new THREE.Mesh(new THREE.BoxGeometry(outer, WALL_T, outer), material);
  floor.position.set(0.5, INNER_MIN - WALL_T / 2, 0.5);
  group.add(floor);

  const wallX = new THREE.BoxGeometry(WALL_T, wallHeight, outer);
  const wallZ = new THREE.BoxGeometry(outer, wallHeight, WALL_T);

  const west = new THREE.Mesh(wallX, material);
  west.position.set(INNER_MIN - WALL_T / 2, wallCenterY, 0.5);
  const east = new THREE.Mesh(wallX, material);
  east.position.set(INNER_MAX + WALL_T / 2, wallCenterY, 0.5);
  const north = new THREE.Mesh(wallZ, material);
  north.position.set(0.5, wallCenterY, INNER_MIN - WALL_T / 2);
  const south = new THREE.Mesh(wallZ, material);
  south.position.set(0.5, wallCenterY, INNER_MAX + WALL_T / 2);
  group.add(west, east, north, south);

  return group;
}
