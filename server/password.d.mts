export function validPasswordHash(hash: unknown): hash is string
export function hashPassword(password: string): Promise<string>
export function verifyPassword(password: string, encoded: string): Promise<boolean>
