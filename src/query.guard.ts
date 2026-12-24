import { type CanActivate, type ExecutionContext, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import type { NodeRequest } from '@nestjs/platform-node';

type RouteArgument = { data?: unknown; schema?: { shape?: object } };

/**
 * Refuses every query parameter that the handler does not declare with `@Query('name')` or with the keys of
 * `@Query({ schema: z.object(...) })`. A handler without `@Query` takes none. Nest has no public way to read what a handler
 * declares, so this uses the metadata of its decorators; test/query.test.ts fails if that changes.
 */
@Injectable()
export class QueryGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, context.getClass(), context.getHandler().name) ??
      {}) as Record<string, RouteArgument>;
    const declared = Object.entries(args)
      .filter(([key]) => key.startsWith(`${RouteParamtypes.QUERY}:`))
      .flatMap(([, { data, schema }]) => (typeof data === 'string' ? data : Object.keys(schema?.shape ?? {})));

    const { query } = context.switchToHttp().getRequest<NodeRequest>();
    const unknown = Object.keys(query).filter((name) => !declared.includes(name));
    if (unknown.length > 0) {
      throw new UnprocessableEntityException(unknown.map((name) => `${name}: unknown query parameter`));
    }
    return true;
  }
}
