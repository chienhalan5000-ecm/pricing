import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { NodeRequest } from '@nestjs/platform-node';
import { z } from 'zod';

const claims = z.object({
  iss: z.literal('identity'),
  aud: z.literal('pricing'),
  sub: z.uuid(),
  exp: z.number(),
  role: z.enum(['seller', 'buyer']),
  shop_id: z.uuid().optional(),
});
const header = z.object({ alg: z.literal('EdDSA') });
export type Caller = { userId: string; role: 'seller' | 'buyer'; shopId?: string | undefined };

const ACCESS = 'access';
/** Who may call the route. A route without `Allow` answers 403 to everybody. */
export const Allow = (role: Caller['role'] | 'everybody') => SetMetadata(ACCESS, role);

const callers = new WeakMap<object, Caller>();
/** The caller of the request, from the verified token. */
export const FromToken = createParamDecorator((_: unknown, context: ExecutionContext) =>
  callers.get(context.switchToHttp().getRequest<object>()),
);

const decode = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString());

/** Checks the token that `identity` signs with Ed25519 for one service and five minutes. */
@Injectable()
export class CallerGuard implements CanActivate {
  readonly #key: KeyObject;

  constructor(
    publicKey: string,
    private readonly reflector: Reflector,
  ) {
    this.#key = createPublicKey(publicKey);
  }

  canActivate(context: ExecutionContext): boolean {
    const allowed = this.reflector.getAllAndOverride<string | undefined>(ACCESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed === 'everybody') return true;
    const request = context.switchToHttp().getRequest<NodeRequest>();
    const caller = this.#verify(request.headers.authorization);
    if (!caller) throw new UnauthorizedException('A valid token is needed');
    if (caller.role !== allowed) throw new ForbiddenException('This role may not do that');
    callers.set(request, caller);
    return true;
  }

  #verify(authorization: string | undefined): Caller | null {
    const [, head, body, signature] = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization ?? '') ?? [];
    if (!head || !body || !signature) return null;
    if (!verify(null, Buffer.from(`${head}.${body}`), this.#key, Buffer.from(signature, 'base64url'))) return null;
    if (!header.safeParse(decode(head)).success) return null;
    const { success, data } = claims.safeParse(decode(body));
    if (!success || data.exp * 1000 < Date.now()) return null;
    if (data.role === 'seller' && !data.shop_id) return null;
    return { userId: data.sub, role: data.role, shopId: data.shop_id };
  }
}
