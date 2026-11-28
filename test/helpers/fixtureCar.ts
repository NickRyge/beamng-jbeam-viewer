// Fixture vehicle text shared by the focus and live-update tests.
// One row per line, so cursor lines map to rows.
export const CAR = `{
"car": {
  "information": {"name": "Car"},
  "slotType": "main",
  "slots": [
    ["type", "default", "description"],
    ["car_rack", "rack", "Rack"],
  ],
  "nodes": [
    ["id", "posX", "posY", "posZ"],
    {"group": "body"},
    ["c1", 0, 0, 0],
    ["c2", 1, 0, 0],
    ["c3", 0, 1, 0],
  ],
  "beams": [
    ["id1:", "id2:"],
    ["c1", "c2"],
    ["c3", "r2"],
  ],
},

"rack": {
  "information": {"name": "Rack"},
  "slotType": "car_rack",
  "nodes": [
    ["id", "posX", "posY", "posZ"],
    {"group": "rack"},
    ["r1", 0, 0, 1],
    ["r2", 1, 0, 1],
  ],
  "beams": [
    ["id1:", "id2:"],
    {"beamSpring": 5000, "beamDamp": 20},
    ["r1", "r2"], ["r1", "c1"],
  ],
  "flexbodies": [
    ["mesh", "[group]:", "nonFlexMaterials"],
    ["rack_mesh", ["rack", "body"]],
  ],
},
"unused": {"information": {"name": "U"}, "slotType": "car_other", "nodes": [["id", "posX", "posY", "posZ"], ["u1", 0, 0, 0]]},
}`;
export const VPATH = '/vehicles/car/car.jbeam';
