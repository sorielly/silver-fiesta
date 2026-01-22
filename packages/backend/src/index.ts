import express from 'express';
import expressWs from 'express-ws';
import cors from 'cors';
import { redisClient, closeConnections } from './database/db';
import { errorHandler } from './middleware/error-handler';
import { authMiddleware } from './middleware/auth';

// Import route handlers
import { authRouter } from './routes/auth';
import { leaguesRouter } from './routes/leagues';
import { teamsRouter } from './routes/teams';
import { invitesRouter, inviteValidationRouter } from './routes/invites';
import { lineupsRouter } from './routes/lineups';
import { playersRouter } from './routes/players';

const PORT = process.env.PORT || 3000;

async function startServer() {
  // Initialize Redis
  await redisClient.connect();
  console.log('Redis connected');

  // Create Express app with WebSocket support
  const app = express();
  const wsInstance = expressWs(app);

  // Middleware
  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Health check
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // API routes
  app.use('/v1/auth', authRouter);
  app.use('/v1/invites', inviteValidationRouter); // Public invite validation
  app.use('/v1/players', authMiddleware, playersRouter);
  app.use('/v1/leagues/:league_id/invites', authMiddleware, invitesRouter);
  app.use('/v1/leagues/:league_id/teams/:team_id/lineups', authMiddleware, lineupsRouter);
  app.use('/v1/leagues/:league_id/teams/:team_id/roster', authMiddleware, playersRouter);
  app.use('/v1/leagues/:league_id/teams', authMiddleware, teamsRouter);
  app.use('/v1/leagues/:league_id/transactions', authMiddleware, playersRouter);
  app.use('/v1/leagues', authMiddleware, leaguesRouter);

  // WebSocket endpoint for drafts
  app.ws('/v1/ws', (ws, req) => {
    console.log('WebSocket connection established');

    ws.on('message', (msg) => {
      console.log('WS message:', msg);
      // Handle draft subscriptions
    });

    ws.on('close', () => {
      console.log('WebSocket connection closed');
    });
  });

  // Error handling
  app.use(errorHandler);

  // Start server
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  });

  // Graceful shutdown
  process.on('SIGTERM', async () => {
    console.log('SIGTERM received, shutting down gracefully');
    await closeConnections();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    console.log('SIGINT received, shutting down gracefully');
    await closeConnections();
    process.exit(0);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
