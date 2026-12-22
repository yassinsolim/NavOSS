import type { FastifySerializerCompiler } from 'fastify';
import { ResponseSerializationError } from 'fastify-type-provider-zod';
import { z } from 'zod/v4';

/**
 * Checks and serializes route responses, which hold tens of thousands of coordinates.
 *
 * The type provider's own compiler encodes the response, and Zod's encode direction skips the
 * compiled fast path that parsing has. Parsing checks the same contract and fails the same way,
 * but only for schemas whose input and output are the same: never use this for a response schema
 * with a codec, transform or default.
 */
export const routeResponseSerializerCompiler: FastifySerializerCompiler<unknown> = ({
  method,
  schema,
  url,
}) => {
  // Fastify types this as the route's whole schema but passes the schema of one response status.
  if (!(schema instanceof z.ZodType)) {
    throw new TypeError(`The response schema of ${method} ${url} is not a Zod schema.`);
  }
  return (data) => {
    const result = schema.safeParse(data);
    if (!result.success) {
      throw new ResponseSerializationError(method, url, { cause: result.error });
    }
    return JSON.stringify(result.data);
  };
};
