const express = require('express');
const serverless = require('serverless-http');
const { Client } = require('pg');

const app = express();
app.use(express.json());

// Helper for simple endpoint logic
const handleSimpleEndpoint = async (req, res) => {
  const simulateDelay = req.query.delay ? parseInt(req.query.delay, 10) : 0;
  const isConcurrencyTest = req.query.test === 'concurrency';

  if (simulateDelay > 0) {
    await new Promise((resolve) => setTimeout(resolve, simulateDelay));
  }

  if (isConcurrencyTest) {
    const randomVal = Math.random();
    if (randomVal < 0.15) {
      await new Promise((resolve) => setTimeout(resolve, 11000));
      return res.status(504).json({ error: "Gateway Timeout (Simulated Serverless Limit)" });
    } else if (randomVal < 0.25) {
      return res.status(500).json({ error: "Internal Server Error (Simulated Connection Rate Limit)" });
    }
  }

  return res.status(200).json({
    message: "Success",
    timestamp: new Date().toISOString(),
    executionTimeMs: simulateDelay,
  });
};

// Helper for db endpoint logic
const handleDbEndpoint = async (req, res) => {
  const dbUrl = process.env.DATABASE_URL;

  // Graceful fallback to mock DB response if DATABASE_URL is not configured
  if (!dbUrl || dbUrl.includes('placeholder') || dbUrl.trim() === '') {
    const randomLatency = Math.floor(Math.random() * 150) + 80;
    const isHighConcurrency = req.query.concurrency === '100';
    const isMediumConcurrency = req.query.concurrency === '50';

    let shouldFail = false;
    let failReason = '';

    if (isHighConcurrency) {
      shouldFail = Math.random() < 0.40;
      failReason = "Connection Pool Exhaustion: Too many clients already (Simulated database limit)";
    } else if (isMediumConcurrency) {
      shouldFail = Math.random() < 0.15;
      failReason = "Timeout waiting for database connection (Simulated)";
    }

    await new Promise((resolve) => setTimeout(resolve, randomLatency));

    if (shouldFail) {
      return res.status(500).json({
        error: failReason,
        isMock: true,
      });
    }

    return res.status(200).json({
      message: "Successful query (Mock DB fallback)",
      timestamp: new Date().toISOString(),
      dbTime: new Date().toISOString(),
      isMock: true,
      latencyMs: randomLatency,
    });
  }

  // Real Database Flow (Open fresh connection per invocation)
  const client = new Client({
    connectionString: dbUrl,
    ssl: {
      rejectUnauthorized: false
    }
  });

  try {
    await client.connect();

    await client.query(`
      CREATE TABLE IF NOT EXISTS serverless_hits (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        endpoint_called VARCHAR(50)
      );
    `);

    await client.query(
      'INSERT INTO serverless_hits (endpoint_called) VALUES ($1)',
      ['db-endpoint']
    );

    const dbRes = await client.query('SELECT NOW() as db_now, COUNT(*) as hit_count FROM serverless_hits');
    const result = dbRes.rows[0];

    await client.end();

    return res.status(200).json({
      message: "Successful query",
      timestamp: new Date().toISOString(),
      dbTime: result.db_now,
      totalHits: parseInt(result.hit_count, 10),
      isMock: false,
    });
  } catch (error) {
    try {
      await client.end();
    } catch (_) {}

    return res.status(500).json({
      error: "Database Connection Error: " + error.message,
      details: error.stack,
      isMock: false,
    });
  }
};

// Mount handlers with and without /api prefix to support different route styles
app.get('/api/simple-endpoint', handleSimpleEndpoint);
app.get('/simple-endpoint', handleSimpleEndpoint);

app.get('/api/db-endpoint', handleDbEndpoint);
app.get('/db-endpoint', handleDbEndpoint);

// Fallback route to verify backend status
app.get('*', (req, res) => {
  res.json({
    status: "Express Serverless Backend Running",
    path: req.path
  });
});

module.exports.handler = serverless(app);
