import { createErrorHandler } from '../../shared/validate.js';
// Standard error handling middleware for microservices
// Last Express error handler of a service (see shared/validate.js): body-parser errors become 413/400 with a plain message,
// database complaints about the caller's input become 400/409, everything else a generic 500 (detail logged, never sent).
const sharedHandler = createErrorHandler({ service: 'service' });
export const errorHandler = (err, req, res, next) => sharedHandler(err, req, res, next);

// Standard success response helper
export const successResponse = (data, message = null) => {
  const response = {
    success: true,
    data,
    timestamp: new Date().toISOString()
  };
  
  if (message) {
    response.message = message;
  }
  
  return response;
};

// Standard error response body helper.
// Returns the JSON body; callers send it themselves, e.g.
//   res.status(400).json(errorResponse('Name is required'));
//   res.status(500).json(errorResponse('Failed to load data', error.message));
// (It used to throw, which turned every intended 4xx into a 500 and crashed handlers that
// called it from inside a catch block with an unhandled rejection.)
export const errorResponse = (message, details = undefined) => {
  const response = {
    success: false,
    error: message,
    timestamp: new Date().toISOString()
  };

  // A string `details` is usually error.message (SQL, file paths): logged by the caller, sent only when explicitly enabled for
  // debugging. Structured details (a list of field errors) are meant for the client and are kept.
  if (details !== undefined && details !== null && (typeof details !== 'string' || process.env.EXPOSE_ERROR_DETAILS === 'true')) {
    response.details = details;
  }

  return response;
};

export default { errorHandler, successResponse, errorResponse };
