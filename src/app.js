import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import mongoSanitize from 'express-mongo-sanitize';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import routes from './routes/index.js';
import errorHandler from './middlewares/errorHandler.middleware.js';
import { globalLimiter } from './middlewares/rateLimiter.middleware.js';
import config from './config/environment.js';

const app = express();

const parseTrustProxy = (value) => {
  if (value === undefined || value === null || value === '') {
    return process.env.NODE_ENV === 'production' ? 1 : false;
  }

  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'off') return false;
  if (normalized === 'true') return true;

  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) ? parsed : normalized;
};

app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// Security middleware
app.use(helmet());
app.use(mongoSanitize()); // Prevent NoSQL injection

// CORS configuration
const corsOptions = {
  origin: config.env === 'development' ? true : (config.allowedOrigins || []),
  credentials: true,
  optionsSuccessStatus: 200
};
app.use(cors(corsOptions));

// FreightTiger webhooks need the raw body for HMAC verification. The raw parser
// marks the request as parsed, so the global JSON parser will skip this path.
app.use('/api/v1/webhooks/ft', express.raw({ type: 'application/json', limit: '1mb' }));

// Body parsers
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Logging
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined'));
}

// Rate limiting
app.use(globalLimiter);

// API routes
app.use('/api/v1', routes);

// Root endpoint
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Cloudtruck API Server',
    version: '1.0.0',
    documentation: '/api/v1/health'
  });
});

// Global error handler (must be last)
app.use(errorHandler);

export default app;
