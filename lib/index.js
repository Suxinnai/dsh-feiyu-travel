import { homedir } from 'node:os'
import { join } from 'node:path'
import { registerTravelRoutes } from './travel-routes.js'

export const name = 'feiyu-travel'

export function apply(ctx) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  ctx.inject(['connection'], browser => registerTravelRoutes(browser, home))
}
