import { WebSocket } from 'ws';
import { query } from '../database/db';

interface DraftConnection {
  ws: WebSocket;
  userId: string;
  draftId: string;
  teamId: string | null;
}

/**
 * Draft WebSocket Manager
 *
 * Manages WebSocket connections for live drafts.
 * Handles:
 * - Connection authentication
 * - Draft room subscriptions
 * - Real-time pick broadcasts
 * - Clock updates
 */
export class DraftWebSocketManager {
  private connections: Map<string, DraftConnection> = new Map();

  /**
   * Handle new WebSocket connection
   */
  async handleConnection(ws: WebSocket, userId: string, draftId: string) {
    const connectionId = `${userId}_${draftId}_${Date.now()}`;

    // Verify user is in this league
    const teamResult = await query(
      `SELECT t.team_id
       FROM teams t
       JOIN drafts d ON d.league_id = t.league_id
       WHERE d.draft_id = $1 AND t.owner_user_id = $2`,
      [draftId, userId]
    );

    const teamId = teamResult.rows[0]?.team_id || null;

    // Store connection
    const connection: DraftConnection = {
      ws,
      userId,
      draftId,
      teamId
    };

    this.connections.set(connectionId, connection);

    // Send initial draft state
    await this.sendDraftState(connection);

    // Handle messages from client
    ws.on('message', async (message) => {
      try {
        const data = JSON.parse(message.toString());
        await this.handleMessage(connection, data);
      } catch (error) {
        console.error('Error handling WebSocket message:', error);
        this.sendError(ws, 'Invalid message format');
      }
    });

    // Handle disconnection
    ws.on('close', () => {
      this.connections.delete(connectionId);
      console.log(`Draft connection closed: ${connectionId}`);
    });

    console.log(`Draft connection established: ${connectionId}`);
  }

  /**
   * Send current draft state to a connection
   */
  private async sendDraftState(connection: DraftConnection) {
    const { ws, draftId } = connection;

    // Get draft details
    const draftResult = await query(
      'SELECT * FROM drafts WHERE draft_id = $1',
      [draftId]
    );

    if (draftResult.rows.length === 0) {
      this.sendError(ws, 'Draft not found');
      ws.close();
      return;
    }

    const draft = draftResult.rows[0];

    // Get current pick
    const currentPickResult = await query(
      `SELECT dp.*, t.name as team_name
       FROM draft_picks dp
       JOIN teams t ON t.team_id = dp.team_id
       WHERE dp.draft_id = $1
       AND dp.status = 'PENDING'
       ORDER BY dp.pick_number ASC
       LIMIT 1`,
      [draftId]
    );

    const currentPick = currentPickResult.rows[0] || null;

    // Get recent picks
    const recentPicksResult = await query(
      `SELECT dp.*, t.name as team_name, p.full_name as player_name
       FROM draft_picks dp
       JOIN teams t ON t.team_id = dp.team_id
       LEFT JOIN players p ON p.player_id = dp.player_id
       WHERE dp.draft_id = $1
       AND dp.status = 'COMPLETED'
       ORDER BY dp.pick_number DESC
       LIMIT 10`,
      [draftId]
    );

    this.send(ws, {
      type: 'DRAFT_STATE',
      data: {
        draft,
        currentPick,
        recentPicks: recentPicksResult.rows
      }
    });
  }

  /**
   * Handle message from client
   */
  private async handleMessage(connection: DraftConnection, data: any) {
    const { type, payload } = data;

    switch (type) {
      case 'PING':
        this.send(connection.ws, { type: 'PONG' });
        break;

      case 'REQUEST_STATE':
        await this.sendDraftState(connection);
        break;

      default:
        this.sendError(connection.ws, `Unknown message type: ${type}`);
    }
  }

  /**
   * Broadcast pick made to all connections in draft
   */
  async broadcastPickMade(draftId: string, pickNumber: number, playerId: string, teamId: string) {
    const connections = Array.from(this.connections.values())
      .filter(c => c.draftId === draftId);

    // Get pick details
    const pickResult = await query(
      `SELECT dp.*, t.name as team_name, p.full_name as player_name
       FROM draft_picks dp
       JOIN teams t ON t.team_id = dp.team_id
       LEFT JOIN players p ON p.player_id = dp.player_id
       WHERE dp.draft_id = $1 AND dp.pick_number = $2`,
      [draftId, pickNumber]
    );

    const pick = pickResult.rows[0];

    // Get next pick
    const nextPickResult = await query(
      `SELECT dp.*, t.name as team_name
       FROM draft_picks dp
       JOIN teams t ON t.team_id = dp.team_id
       WHERE dp.draft_id = $1
       AND dp.status = 'PENDING'
       ORDER BY dp.pick_number ASC
       LIMIT 1`,
      [draftId]
    );

    const nextPick = nextPickResult.rows[0] || null;

    // Broadcast to all connections
    for (const connection of connections) {
      this.send(connection.ws, {
        type: 'PICK_MADE',
        data: {
          pick,
          nextPick
        }
      });
    }
  }

  /**
   * Broadcast draft status change
   */
  async broadcastDraftStatus(draftId: string, status: string) {
    const connections = Array.from(this.connections.values())
      .filter(c => c.draftId === draftId);

    for (const connection of connections) {
      this.send(connection.ws, {
        type: 'DRAFT_STATUS_CHANGED',
        data: { status }
      });
    }
  }

  /**
   * Broadcast clock update
   */
  async broadcastClockUpdate(draftId: string, pickNumber: number, secondsRemaining: number) {
    const connections = Array.from(this.connections.values())
      .filter(c => c.draftId === draftId);

    for (const connection of connections) {
      this.send(connection.ws, {
        type: 'CLOCK_UPDATE',
        data: { pickNumber, secondsRemaining }
      });
    }
  }

  /**
   * Send message to a WebSocket
   */
  private send(ws: WebSocket, message: any) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  /**
   * Send error to a WebSocket
   */
  private sendError(ws: WebSocket, message: string) {
    this.send(ws, {
      type: 'ERROR',
      error: message
    });
  }
}

// Singleton instance
export const draftWebSocketManager = new DraftWebSocketManager();
