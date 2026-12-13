/** 逻辑坐标系下的矩形（CSS 像素，**世界坐标**）。 */
export interface Frame {
  x: number
  y: number
  w: number
  h: number
  rotation?: number
}
