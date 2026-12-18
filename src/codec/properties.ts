/**
 * defines an own enumerable data property, as JSON.parse creates them; the descriptor has no prototype, so that a `get`
 * or `set` added to Object.prototype does not turn it into an accessor descriptor
 */
export const define = (target: object, key: string, value: unknown): void => {
  Object.defineProperty(target, key, { __proto__: null, value, enumerable: true, writable: true, configurable: true } as PropertyDescriptor)
}
