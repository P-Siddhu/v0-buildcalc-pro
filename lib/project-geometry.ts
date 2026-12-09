/*
 * Shared area and plan-geometry rules for the planner, dashboard and estimator.
 *
 * Units: plot and room dimensions are in feet (rooms may be entered in metres
 * and are converted here). Plan-overlap checks run in canvas units, the same
 * scale the House Planner draws with.
 */

export type FindingSeverity = "error" | "warning" | "info" | "ok"

export type GeometryFinding = {
  id: string
  severity: FindingSeverity
  field: string
  title: string
  reason: string
  code: string
}

export type FloorKey = "ground" | "first" | "second"

export type PlanRoom = {
  id: string
  name: string
  length: number
  width: number
  unit: "ft" | "m"
  x: number
  y: number
}

export type PlanGeometry = {
  plotLength: number
  plotWidth: number
  roomsByFloor: Record<FloorKey, PlanRoom[]>
}

export const PLAN_CANVAS_WIDTH = 96
export const PLAN_CANVAS_HEIGHT = 66

const FT_PER_M = 3.28084
const AREA_TOLERANCE = 0.01
const FOOTPRINT_TOLERANCE = 0.005
const PLOT_DIMENSION_TOLERANCE_FT = 0.5

const FLOOR_LABEL: Record<FloorKey, string> = {
  ground: "Ground floor",
  first: "First floor",
  second: "Second floor",
}

export function roomSizeFt(room: Pick<PlanRoom, "length" | "width" | "unit">) {
  const factor = room.unit === "m" ? FT_PER_M : 1
  return { length: room.length * factor, width: room.width * factor }
}

export function roomAreaSqft(room: Pick<PlanRoom, "length" | "width" | "unit">) {
  const { length, width } = roomSizeFt(room)
  return length * width
}

export function estimationAreaSqft(inputs: { builtUpArea: number; floors: number }) {
  return inputs.builtUpArea * Math.max(1, inputs.floors)
}

function requiredFloors(floors: number): FloorKey[] {
  const count = Math.min(3, Math.max(1, Math.floor(floors)))
  return (["ground", "first", "second"] as const).slice(0, count)
}

type CanvasRect = { id: string; name: string; x: number; y: number; w: number; h: number }

function toCanvasRect(room: PlanRoom, plotLength: number, plotWidth: number): CanvasRect {
  const { length, width } = roomSizeFt(room)
  return {
    id: room.id,
    name: room.name,
    x: room.x,
    y: room.y,
    w: (length / Math.max(plotLength, 1)) * PLAN_CANVAS_WIDTH,
    h: (width / Math.max(plotWidth, 1)) * PLAN_CANVAS_HEIGHT,
  }
}

function isValidRoom(room: PlanRoom) {
  return [room.length, room.width, room.x, room.y].every(Number.isFinite) && room.length > 0 && room.width > 0
}

function overlapArea(a: CanvasRect, b: CanvasRect) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function isOutsidePlan(rect: CanvasRect) {
  return (
    rect.x < -AREA_TOLERANCE ||
    rect.y < -AREA_TOLERANCE ||
    rect.x + rect.w > PLAN_CANVAS_WIDTH + AREA_TOLERANCE ||
    rect.y + rect.h > PLAN_CANVAS_HEIGHT + AREA_TOLERANCE
  )
}

export function validatePlanGeometry(
  inputs: { plotLength: number; plotWidth: number; builtUpArea: number; floors: number },
  plan: PlanGeometry | null,
): GeometryFinding[] {
  if (!plan) return []

  const findings: GeometryFinding[] = []

  if (
    Math.abs(plan.plotLength - inputs.plotLength) > PLOT_DIMENSION_TOLERANCE_FT ||
    Math.abs(plan.plotWidth - inputs.plotWidth) > PLOT_DIMENSION_TOLERANCE_FT
  ) {
    findings.push({
      id: "plan-plot-mismatch",
      severity: "warning",
      field: "plotLength",
      title: "Planner plot differs from project plot",
      reason: `The floor plan was drawn on ${plan.plotLength} × ${plan.plotWidth} ft, but the project plot is ${inputs.plotLength} × ${inputs.plotWidth} ft. Quantities and costs use the project plot, so the plan needs to be redrawn.`,
      code: "Preliminary geometry check (not an IS Code clause)",
    })
  }

  for (const floor of requiredFloors(inputs.floors)) {
    const rooms = plan.roomsByFloor[floor] ?? []

    if (rooms.length === 0) {
      findings.push({
        id: `floor-missing-${floor}`,
        severity: "warning",
        field: "floors",
        title: `${FLOOR_LABEL[floor]} has no rooms planned`,
        reason: `The project has ${inputs.floors} floor(s), but ${FLOOR_LABEL[floor].toLowerCase()} has no room layout. Room-based quantities for this floor cannot be checked.`,
        code: "Preliminary geometry check (not an IS Code clause)",
      })
      continue
    }

    const validRooms = rooms.filter((room) => {
      if (isValidRoom(room)) return true
      findings.push({
        id: `room-invalid-${floor}-${room.id}`,
        severity: "error",
        field: "roomDimensions",
        title: `${room.name}: invalid dimensions`,
        reason: "Room length, width and position must be finite numbers, and length and width must be greater than zero.",
        code: "Preliminary geometry check (not an IS Code clause)",
      })
      return false
    })

    const rects = validRooms.map((room) => toCanvasRect(room, plan.plotLength, plan.plotWidth))

    for (const rect of rects) {
      if (!isOutsidePlan(rect)) continue
      findings.push({
        id: `room-outside-${floor}-${rect.id}`,
        severity: "error",
        field: "roomPosition",
        title: `${rect.name} extends beyond the plot`,
        reason: `${FLOOR_LABEL[floor]}: ${rect.name} lies partly outside the plot boundary. Move or resize it so the room stays within the plot.`,
        code: "Preliminary geometry check (not an IS Code clause)",
      })
    }

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        if (overlapArea(rects[i], rects[j]) <= AREA_TOLERANCE) continue
        findings.push({
          id: `room-overlap-${floor}-${rects[i].id}-${rects[j].id}`,
          severity: "error",
          field: "roomPosition",
          title: `${rects[i].name} overlaps ${rects[j].name}`,
          reason: `${FLOOR_LABEL[floor]}: two rooms share the same space. Each room must occupy its own area.`,
          code: "Preliminary geometry check (not an IS Code clause)",
        })
      }
    }

    const floorCarpet = validRooms.reduce((sum, room) => sum + roomAreaSqft(room), 0)
    if (floorCarpet > inputs.builtUpArea * (1 + FOOTPRINT_TOLERANCE)) {
      findings.push({
        id: `carpet-exceeds-footprint-${floor}`,
        severity: "error",
        field: "builtUpArea",
        title: `${FLOOR_LABEL[floor]} rooms exceed the built-up footprint`,
        reason: `Planned room area on this floor is ${Math.round(floorCarpet).toLocaleString()} sqft, but the built-up area per floor is ${Math.round(inputs.builtUpArea).toLocaleString()} sqft. Either reduce the rooms or increase the built-up area so quantities match the plan.`,
        code: "Preliminary geometry check (not an IS Code clause)",
      })
    }
  }

  return findings
}
