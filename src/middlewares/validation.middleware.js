import { ZodError } from 'zod';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

/**
 * Middleware to validate request data using Zod schemas
 * @param {Object} schema - Zod schema object with body/query/params
 * @returns {Function} Express middleware
 */
export const validate = (schema) => {
  return (req, res, next) => {
    try {
      // Validate request data
      const validated = schema.parse({
        body: req.body,
        query: req.query,
        params: req.params
      });

      // Replace request data with validated data
      req.body = validated.body || req.body;
      req.query = validated.query || req.query;
      req.params = validated.params || req.params;

      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const issues = error.issues || error.errors || [];
        // Format Zod errors
        const errors = issues.map((err) => ({
          field: Array.isArray(err.path) ? err.path.join('.') : '',
          message: err.message
        }));

        logger.warn('Request validation failed', {
          path: req.originalUrl,
          method: req.method,
          fields: errors.map((entry) => entry.field).filter(Boolean),
          messages: errors.map((entry) => entry.message)
        });
        return next(new ApiError(400, 'Validation failed', errors));
      }
      next(error);
    }
  };
};

export default validate;
