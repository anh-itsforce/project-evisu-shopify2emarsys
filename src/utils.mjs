import { EmarsysRequestError } from './authenticatedService.mjs'
import winston from 'winston'

// Logger configuration (you can customize this)
export const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.printf(({ timestamp, level, message }) => {
      return `${timestamp} [${level}]: ${message}`
    })
  ),
  transports: [
    new winston.transports.Console(),
    // You can add other transports like File for persistent logging
  ]
})

export function handleError(error) {
  logger.error(error instanceof EmarsysRequestError
    ? `Upstream request failed: ${JSON.stringify(error.diagnostics)}`
    : 'Upstream request failed') // Never log third-party error bodies or credentials.

  // Additional error handling actions (optional)
  // - Notify administrators
  // - Send error reports
  // - Fallback logic
}
