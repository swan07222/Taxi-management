// Reads a boundary typed as one "经度,纬度" pair per line. `invalid` lists the line numbers that are
// not a coordinate, so a typo is reported instead of silently changing the shape.
export function boundary(text: string) {
  const points: [number, number][] = []
  const invalid: number[] = []
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    const [longitude, latitude, ...rest] = line
      .trim()
      .split(/\s*[,，]\s*|\s+/)
      .map((part) => (part ? Number(part) : NaN))
    if (!rest.length && Math.abs(longitude) <= 180 && Math.abs(latitude) <= 90)
      points.push([longitude, latitude])
    else invalid.push(i + 1)
  })
  return { points, invalid }
}
