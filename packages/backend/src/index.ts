import express from 'express';
import expressWs from 'express-ws';
import cors from 'cors';
import { redisClient, closeConnections } from './database/db';
import { errorHandler } from './middleware/error-handler';
import { authMiddleware } from './middleware/auth';
import { scheduleRecurringJobs } from './jobs/queue';
import './jobs/waiver-processing'; // Initialize worker
import './jobs/trade-auto-approve'; // Initialize worker
import './jobs/provider-sync'; // Initialize worker
import './jobs/scoring-calculate'; // Initialize worker

// Import route handlers
import { authRouter } from './routes/auth';
import { leaguesRouter } from './routes/leagues';
import { teamsRouter } from './routes/teams';
import { invitesRouter, inviteValidationRouter } from './routes/invites';
import { lineupsRouter } from './routes/lineups';
import { playersRouter } from './routes/players';
import { waiversRouter } from './routes/waivers';
import { tradesRouter } from './routes/trades';
import { providerRouter } from './routes/provider';
import { matchupsRouter } from './routes/matchups';
import { draftsRouter } from './routes/drafts';
import { adminRouter } from './routes/admin';
import { draftWebSocketManager } from './services/draft-websocket';

const PORT = process.env.PORT || 3000;

async function startServer() {
  // Initialize Redis
  await redisClient.connect();
  console.log('Redis connected');

  // Schedule recurring jobs
  await scheduleRecurringJobs();
  console.log('Background jobs scheduled');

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
  app.use('/v1/provider', authMiddleware, providerRouter);
  app.use('/v1/leagues/:league_id/invites', authMiddleware, invitesRouter);
  app.use('/v1/leagues/:league_id/teams/:team_id/lineups', authMiddleware, lineupsRouter);
  app.use('/v1/leagues/:league_id/teams/:team_id/roster', authMiddleware, playersRouter);
  app.use('/v1/leagues/:league_id/teams', authMiddleware, teamsRouter);
  app.use('/v1/leagues/:league_id/transactions', authMiddleware, playersRouter);
  app.use('/v1/leagues/:league_id/waivers', authMiddleware, waiversRouter);
  app.use('/v1/leagues/:league_id/trades', authMiddleware, tradesRouter);
  app.use('/v1/leagues/:league_id/matchups', authMiddleware, matchupsRouter);
  app.use('/v1/leagues/:league_id/standings', authMiddleware, matchupsRouter);
  app.use('/v1/leagues/:league_id/drafts', authMiddleware, draftsRouter);
  app.use('/v1/leagues/:league_id', authMiddleware, adminRouter);
  app.use('/v1/leagues', authMiddleware, leaguesRouter);

  // WebSocket endpoint for drafts
  app.ws('/v1/ws/drafts/:draft_id', async (ws, req) => {
    try {
      // Extract user ID from query param or header (simplified auth)
      const userId = req.query.user_id as string;
      const draftId = req.params.draft_id;

      if (!userId || !draftId) {
        ws.send(JSON.stringify({ type: 'ERROR', error: 'Missing user_id or draft_id' }));
        ws.close();
        return;
      }

      // Handle the draft connection
      await draftWebSocketManager.handleConnection(ws, userId, draftId);
    } catch (error) {
      console.error('Error establishing WebSocket connection:', error);
      ws.close();
    }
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
