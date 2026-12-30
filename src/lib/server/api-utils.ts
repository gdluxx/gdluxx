import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { ClientError } from '$lib/server/clientError';

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  timestamp: string;
}

export const createApiResponse = <T>(data: T): Response => {
  const response: ApiResponse<T> = {
    success: true,
    data,
    timestamp: new Date().toISOString(),
  };
  return json(response);
};

export const createApiError = (message: string, statusCode = 500): Response => {
  const errorResponse: ApiResponse = {
    success: false,
    error: message,
    timestamp: new Date().toISOString(),
  };
  return json(errorResponse, { status: statusCode });
};

export const getClientSafeMessage = (err: Error): string => {
  if (dev || err instanceof ClientError) {
    return err.message;
  }

  if (err.name === 'NotFoundError') {
    return 'Resource not found.';
  }
  if (err.name === 'AuthenticationError') {
    return 'Authentication required.';
  }
  if (err.name === 'AuthorizationError') {
    return 'Insufficient permissions.';
  }

  return 'An unexpected error occurred.';
};

export const handleApiError = (err: unknown): Response => {
  const message =
    err instanceof Error ? getClientSafeMessage(err) : 'An unexpected error occurred.';
  return createApiError(message, err instanceof ClientError ? err.statusCode : 500);
};

export const readJsonObject = async (request: Request): Promise<Record<string, unknown>> => {
  const body: unknown = await request.json().catch((error) => {
    throw new ClientError('Invalid JSON payload.', 400, { cause: error });
  });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ClientError('Expected a JSON object.', 400);
  }
  return body as Record<string, unknown>;
};
