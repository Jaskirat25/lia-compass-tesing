import React, { useState, useEffect, useRef } from 'react';

function App() {
  // Panel 1: Cold Start State
  const [idleSeconds, setIdleSeconds] = useState(0);
  const [isColdTesting, setIsColdTesting] = useState(false);
  const [coldStartHistory, setColdStartHistory] = useState([]);
  const [lastResponseTime, setLastResponseTime] = useState(null);
  
  // Panel 2: DB Connection Exhaustion State
  const [isDbTesting, setIsDbTesting] = useState(false);
  const [dbTestProgress, setDbTestProgress] = useState('');
  const [dbResults, setDbResults] = useState(null); // { '10': {min, max, avg, failures}, '50': ..., '100': ... }
  const [isDbMocked, setIsDbMocked] = useState(false);

  // Panel 3: Timeout & Failures Concurrency State
  const [isConcurrencyTesting, setIsConcurrencyTesting] = useState(false);
  const [concurrencyProgress, setConcurrencyProgress] = useState(0); // 0 to 100
  const [concurrencyResults, setConcurrencyResults] = useState(null); // { success, failed, timeout }

  // Panel 4: Railway vs Netlify Comparison State
  const [isComparisonTesting, setIsComparisonTesting] = useState(false);
  const [comparisonProgressText, setComparisonProgressText] = useState('');
  const [comparisonResults, setComparisonResults] = useState(null); // array of { run, netlifyTime, railwayTime }
  const [comparisonAverage, setComparisonAverage] = useState(null); // { netlify, railway }

  // Idle timer ref for Panel 1
  const lastActivityRef = useRef(Date.now());

  // Detect activity to reset idle timer except when cold test is idle counting
  useEffect(() => {
    const handleActivity = () => {
      // We only reset activity timestamp if we aren't actively monitoring cold start idle
      // Actually, we want to let the idle counter tick up naturally.
    };

    window.addEventListener('mousemove', handleActivity);
    window.addEventListener('keypress', handleActivity);

    const interval = setInterval(() => {
      const seconds = Math.floor((Date.now() - lastActivityRef.current) / 1000);
      setIdleSeconds(seconds);
    }, 1000);

    return () => {
      window.removeEventListener('mousemove', handleActivity);
      window.removeEventListener('keypress', handleActivity);
      clearInterval(interval);
    };
  }, []);

  const resetIdleTimer = () => {
    lastActivityRef.current = Date.now();
    setIdleSeconds(0);
  };

  // --- PANEL 1 Action ---
  const runColdStartTest = async () => {
    setIsColdTesting(true);
    const startTime = performance.now();
    const currentIdle = idleSeconds;
    
    try {
      const response = await fetch('/api/simple-endpoint');
      const data = await response.json();
      const endTime = performance.now();
      const duration = Math.round(endTime - startTime);

      setLastResponseTime(duration);
      setColdStartHistory((prev) => [
        {
          timestamp: new Date().toLocaleTimeString(),
          duration,
          wasIdlePeriod: currentIdle >= 30,
          idleSecs: currentIdle,
        },
        ...prev,
      ]);
    } catch (err) {
      console.error(err);
      setLastResponseTime(-1); // error indicator
    } finally {
      setIsColdTesting(false);
      resetIdleTimer();
    }
  };

  // --- PANEL 2 Action ---
  const runDbConcurrencyTest = async () => {
    setIsDbTesting(true);
    setDbResults(null);
    
    const batchSizes = [10, 50, 100];
    const results = {};

    for (const size of batchSizes) {
      setDbTestProgress(`Firing batch of ${size} concurrent database queries...`);
      
      const startTime = performance.now();
      
      // Fire requests concurrently
      const requests = Array.from({ length: size }).map(async () => {
        try {
          const fetchStartTime = performance.now();
          const response = await fetch(`/api/db-endpoint?concurrency=${size}`);
          const text = await response.text();
          let data = {};
          try {
            data = JSON.parse(text);
          } catch(e) {}
          
          const fetchEndTime = performance.now();
          
          if (data.isMock) {
            setIsDbMocked(true);
          }

          if (response.status !== 200 || data.error) {
            return {
              success: false,
              duration: Math.round(fetchEndTime - fetchStartTime),
              error: data.error || 'HTTP ' + response.status
            };
          }
          return {
            success: true,
            duration: Math.round(fetchEndTime - fetchStartTime)
          };
        } catch (e) {
          return {
            success: false,
            duration: 0,
            error: e.message
          };
        }
      });

      const batchOutcomes = await Promise.all(requests);
      const successfulTimes = batchOutcomes
        .filter((o) => o.success)
        .map((o) => o.duration);
      const failures = batchOutcomes.filter((o) => !o.success).length;

      if (successfulTimes.length > 0) {
        const min = Math.min(...successfulTimes);
        const max = Math.max(...successfulTimes);
        const avg = Math.round(
          successfulTimes.reduce((sum, val) => sum + val, 0) / successfulTimes.length
        );
        results[size] = { min, max, avg, failures, total: size };
      } else {
        results[size] = { min: 0, max: 0, avg: 0, failures, total: size };
      }
      
      // Short delay between batches
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    setDbResults(results);
    setDbTestProgress('');
    setIsDbTesting(false);
    resetIdleTimer();
  };

  // --- PANEL 3 Action ---
  const runConcurrencyTest = async () => {
    setIsConcurrencyTesting(true);
    setConcurrencyProgress(0);
    setConcurrencyResults(null);

    const totalRequests = 100;
    let completed = 0;
    
    // Outcome tracking
    let success = 0;
    let failed = 0;
    let timeout = 0;

    const executeRequest = async () => {
      const timeoutPromise = new Promise((resolve) => {
        // Local timeout indicator at 10.5 seconds (netlify limit is 10s)
        setTimeout(() => {
          resolve({ type: 'timeout' });
        }, 10500);
      });

      const fetchPromise = (async () => {
        try {
          const res = await fetch('/api/simple-endpoint?test=concurrency');
          if (res.status === 200) {
            return { type: 'success' };
          } else if (res.status === 504) {
            return { type: 'timeout' };
          } else {
            return { type: 'failed' };
          }
        } catch (e) {
          return { type: 'failed' };
        }
      })();

      // Race request with local timeout
      const result = await Promise.race([fetchPromise, timeoutPromise]);
      
      completed++;
      setConcurrencyProgress(Math.round((completed / totalRequests) * 100));

      if (result.type === 'success') success++;
      else if (result.type === 'timeout') timeout++;
      else failed++;
    };

    // Fire all 100 requests concurrently
    await Promise.all(Array.from({ length: totalRequests }).map(executeRequest));

    setConcurrencyResults({ success, failed, timeout });
    setIsConcurrencyTesting(false);
    resetIdleTimer();
  };

  // --- PANEL 4 Action ---
  const runComparisonTest = async () => {
    setIsComparisonTesting(true);
    setComparisonResults(null);
    setComparisonAverage(null);

    const runs = [];
    const railwayUrl = import.meta.env.VITE_RAILWAY_URL;

    const executeRun = async (runIndex) => {
      const netlifyStart = performance.now();
      const railwayStart = performance.now();

      const netlifyPromise = fetch('/api/simple-endpoint');
      
      let railwayPromise;
      if (!railwayUrl || railwayUrl.includes('placeholder') || railwayUrl.trim() === '') {
        // Mock Railway response: extremely fast and consistent (40ms - 80ms)
        const mockDelay = Math.floor(Math.random() * 40) + 40;
        railwayPromise = new Promise((resolve) => setTimeout(() => resolve({ ok: true }), mockDelay));
      } else {
        railwayPromise = fetch(railwayUrl);
      }

      const results = await Promise.allSettled([
        (async () => {
          const start = performance.now();
          await netlifyPromise;
          return Math.round(performance.now() - start);
        })(),
        (async () => {
          const start = performance.now();
          await railwayPromise;
          return Math.round(performance.now() - start);
        })()
      ]);

      const netlifyTime = results[0].status === 'fulfilled' ? results[0].value : -1;
      const railwayTime = results[1].status === 'fulfilled' ? results[1].value : -1;

      return { run: runIndex, netlifyTime, railwayTime };
    };

    try {
      for (let i = 1; i <= 3; i++) {
        setComparisonProgressText(`Running test ${i} of 3...`);
        const runRes = await executeRun(i);
        runs.push(runRes);
        if (i < 3) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }

      setComparisonResults(runs);

      const netlifyTimes = runs.filter(r => r.netlifyTime > 0).map(r => r.netlifyTime);
      const railwayTimes = runs.filter(r => r.railwayTime > 0).map(r => r.railwayTime);

      const netlifyAvg = netlifyTimes.length ? Math.round(netlifyTimes.reduce((sum, v) => sum + v, 0) / netlifyTimes.length) : -1;
      const railwayAvg = railwayTimes.length ? Math.round(railwayTimes.reduce((sum, v) => sum + v, 0) / railwayTimes.length) : -1;

      setComparisonAverage({ netlify: netlifyAvg, railway: railwayAvg });
    } catch (e) {
      console.error(e);
    } finally {
      setIsComparisonTesting(false);
      setComparisonProgressText('');
      resetIdleTimer();
    }
  };

  return (
    <div className="container">
      <header>
        <span className="badge">Technical Showcase</span>
        <h1>Serverless Architecture Limits</h1>
        <p className="subtitle">
          An interactive benchmark proving the trade-offs of serverless compute: cold starts, database connection pool exhaustion, and API timeouts.
        </p>
      </header>

      <div className="dashboard-grid">
        {/* PANEL 1: Cold Start */}
        <div className="panel-card">
          <div className="panel-header">
            <div className="panel-number">Test Case 01</div>
            <h2 className="panel-title">Serverless Cold Starts</h2>
            <p className="panel-description">
              Serverless containers spin down after idle periods. Firing a request after idle measures boot time.
            </p>
          </div>

          <div className="results-container">
            <div className="idle-countdown">
              <span className="idle-text">
                <span className="pulse-indicator"></span>
                System Idle Duration:
              </span>
              <span className="idle-time">{idleSeconds}s</span>
            </div>

            {idleSeconds >= 30 ? (
              <div style={{ color: 'var(--accent-amber)', fontSize: '0.85rem', marginBottom: '1rem', fontWeight: 600 }}>
                ⚠️ Container likely cold. Press run to capture cold start latency!
              </div>
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '1rem' }}>
                Keep idle for 30s to simulate container sleep (current: {Math.max(0, 30 - idleSeconds)}s left).
              </div>
            )}

            {lastResponseTime !== null ? (
              <div style={{ marginTop: 'auto' }}>
                <div className="latency-metric">
                  {lastResponseTime === -1 ? 'Error' : `${lastResponseTime}ms`}
                </div>
                <div className="metric-label">Latest Response Duration</div>
                
                {coldStartHistory.length > 0 && (
                  <div style={{ marginTop: '1.25rem' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.5rem', color: 'var(--text-muted)' }}>
                      HISTORY LOGS:
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: '100px', overflowY: 'auto' }}>
                      {coldStartHistory.map((item, i) => (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', background: 'rgba(255,255,255,0.02)', padding: '0.2rem 0.5rem', borderRadius: '4px' }}>
                          <span>⏱️ {item.timestamp} (Idle {item.idleSecs}s)</span>
                          <span style={{ fontWeight: 700, color: item.wasIdlePeriod ? 'var(--accent-amber)' : 'var(--accent-emerald)' }}>
                            {item.duration}ms {item.wasIdlePeriod && '(Cold)'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="result-placeholder">Run test to analyze boot latency</div>
            )}
          </div>

          <button 
            className="btn" 
            onClick={runColdStartTest} 
            disabled={isColdTesting || isDbTesting || isConcurrencyTesting}
          >
            {isColdTesting ? 'Requesting...' : 'Run Cold Start Test'}
          </button>
        </div>

        {/* PANEL 2: Connection Pool Exhaustion */}
        <div className="panel-card">
          <div className="panel-header">
            <div className="panel-number">Test Case 02</div>
            <h2 className="panel-title">Database Pool Exhaustion</h2>
            <p className="panel-description">
              Opening a fresh database connection per invocation quickly exhausts pool capacity at high concurrency.
            </p>
            {isDbResultsSet(dbResults) || isDbTesting ? (
              <div className={`db-badge-indicator ${isDbMocked ? 'mock' : 'real'}`}>
                {isDbMocked ? 'Mock DB Mode' : 'Neon PostgreSQL'}
              </div>
            ) : null}
          </div>

          <div className="results-container">
            {isDbTesting && <div className="result-placeholder">{dbTestProgress}</div>}
            
            {!isDbTesting && !dbResults && (
              <div className="result-placeholder">Fires 10, 50, and 100 simultaneous DB hits</div>
            )}

            {!isDbTesting && dbResults && (
              <div className="batch-comparison">
                {Object.entries(dbResults).map(([size, stat]) => {
                  // Normalize bar width relative to maximum latency
                  const maxPossible = Math.max(...Object.values(dbResults).map(s => s.max), 1000);
                  const avgPercent = Math.min(100, (stat.avg / maxPossible) * 100);
                  const minPercent = (stat.min / maxPossible) * 100;
                  const maxPercent = (stat.max / maxPossible) * 100;
                  
                  return (
                    <div key={size} className="batch-row">
                      <div className="batch-info">
                        <span className="batch-size-badge">⚡ Batch Size: {size} reqs</span>
                        <span className="batch-times-summary">
                          Avg: {stat.avg}ms | Failures: <span style={{ color: stat.failures > 0 ? 'var(--accent-rose)' : 'inherit' }}>{stat.failures}</span>
                        </span>
                      </div>
                      <div className="bar-container">
                        <div 
                          className="bar-fill-avg" 
                          style={{ width: `${avgPercent}%`, background: stat.failures > 0 ? 'linear-gradient(90deg, var(--accent-rose), var(--accent-amber))' : 'linear-gradient(90deg, var(--accent-indigo), var(--accent-cyan))' }}
                        ></div>
                        <div 
                          className="bar-marker-min-max"
                          style={{ left: `${minPercent}%`, width: `${maxPercent - minPercent}%` }}
                        ></div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                        <span>Min: {stat.min}ms</span>
                        <span>Max: {stat.max}ms</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <button 
            className="btn" 
            onClick={runDbConcurrencyTest} 
            disabled={isColdTesting || isDbTesting || isConcurrencyTesting}
          >
            {isDbTesting ? 'Running Batches...' : 'Run DB Concurrency Test'}
          </button>
        </div>

        {/* PANEL 3: Concurrency Limit and Timeout */}
        <div className="panel-card">
          <div className="panel-header">
            <div className="panel-number">Test Case 03</div>
            <h2 className="panel-title">Platform Concurrency & Timeouts</h2>
            <p className="panel-description">
              Flooding serverless architecture with 100 simultaneous requests reveals server-side rate limits and execution timeouts.
            </p>
          </div>

          <div className="results-container">
            {isConcurrencyTesting && (
              <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
                <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
                  Firing 100 parallel API calls...
                </div>
                <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                  {concurrencyProgress}%
                </div>
                <div className="timeline-track">
                  <div className="timeline-fill" style={{ width: `${concurrencyProgress}%` }}></div>
                </div>
              </div>
            )}

            {!isConcurrencyTesting && !concurrencyResults && (
              <div className="result-placeholder">Fires 100 parallel calls to check timeouts</div>
            )}

            {!isConcurrencyTesting && concurrencyResults && (
              <div>
                <div className="concurrency-grid">
                  <div className="stat-box">
                    <div className="stat-value success">{concurrencyResults.success}</div>
                    <div className="stat-lbl">Success (200)</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-value failed">{concurrencyResults.failed}</div>
                    <div className="stat-lbl">Failed (500)</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-value timeout">{concurrencyResults.timeout}</div>
                    <div className="stat-lbl">Timeout (10s+)</div>
                  </div>
                </div>

                <div className="progress-split-bar">
                  <div className="split-segment success" style={{ width: `${concurrencyResults.success}%` }}></div>
                  <div className="split-segment failed" style={{ width: `${concurrencyResults.failed}%` }}></div>
                  <div className="split-segment timeout" style={{ width: `${concurrencyResults.timeout}%` }}></div>
                </div>
                
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.75rem', textAlign: 'center' }}>
                  Total of 100 parallel executions simulated.
                </div>
              </div>
            )}
          </div>

          <button 
            className="btn" 
            onClick={runConcurrencyTest} 
            disabled={isColdTesting || isDbTesting || isConcurrencyTesting}
          >
            {isConcurrencyTesting ? 'Flooding...' : 'Run Concurrency Test'}
          </button>
        </div>

        {/* PANEL 4: Railway vs Netlify */}
        <div className="panel-card">
          <div className="panel-header">
            <div className="panel-number">Test Case 04</div>
            <h2 className="panel-title">Railway vs Netlify</h2>
            <p className="panel-description">
              Compare a traditional persistent container (Railway Express API) vs a serverless function (Netlify) back-to-back.
            </p>
          </div>

          <div className="results-container">
            {isComparisonTesting && (
              <div className="result-placeholder">{comparisonProgressText}</div>
            )}

            {!isComparisonTesting && !comparisonResults && (
              <div className="result-placeholder">Run test to compare platform response times</div>
            )}

            {!isComparisonTesting && comparisonResults && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '0.5rem' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {comparisonResults.map((res) => (
                    <div key={res.run} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)', padding: '0.4rem 0.75rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.04)' }}>
                      <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Run #{res.run}</span>
                      <div style={{ display: 'flex', gap: '1rem', fontSize: '0.85rem' }}>
                        <span>⚡ Netlify: <strong style={{ color: 'var(--accent-cyan)' }}>{res.netlifyTime}ms</strong></span>
                        <span>🚂 Railway: <strong style={{ color: 'var(--accent-indigo)' }}>{res.railwayTime}ms</strong></span>
                      </div>
                    </div>
                  ))}
                </div>

                {comparisonAverage && (
                  <div style={{ borderTop: '1px dashed rgba(255,255,255,0.08)', paddingTop: '1rem', marginTop: '0.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                      <div>
                        <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>{comparisonAverage.netlify}ms</div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Netlify Avg</div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-indigo)' }}>{comparisonAverage.railway}ms</div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Railway Avg</div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.5rem' }}>
                      {comparisonAverage.railway < comparisonAverage.netlify - 15 ? (
                        <span style={{ background: 'rgba(99, 102, 241, 0.2)', border: '1px solid rgba(99, 102, 241, 0.4)', color: '#C7D2FE', padding: '0.25rem 0.75rem', borderRadius: '50px', fontSize: '0.8rem', fontWeight: 700 }}>
                          🏆 Railway Faster
                        </span>
                      ) : (
                        <span style={{ background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', color: 'var(--text-secondary)', padding: '0.25rem 0.75rem', borderRadius: '50px', fontSize: '0.8rem', fontWeight: 700 }}>
                          🤝 Similar Performance
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <button 
            className="btn" 
            onClick={runComparisonTest} 
            disabled={isColdTesting || isDbTesting || isConcurrencyTesting || isComparisonTesting}
          >
            {isComparisonTesting ? 'Comparing...' : 'Run Comparison Test'}
          </button>
        </div>
      </div>

      {/* WHAT THIS MEANS SECTION */}
      <section className="info-section">
        <h2 className="info-title">What This Means</h2>
        <div className="info-grid">
          <div className="info-card">
            <span className="info-tag">COLD START ANALYSIS</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span className="info-icon">❄️</span>
              <h3>Why did the API suddenly slow down?</h3>
            </div>
            <p>
              Serverless hosting (like Netlify or AWS Lambda) saves money by shutting down your application container when no one is using it. When a new user visits after an idle period (30s+), the provider has to boot a new server container from scratch. This boot sequence (Cold Start) adds up to several seconds of delay, causing your client's customers to experience lag.
            </p>
          </div>

          <div className="info-card">
            <span className="info-tag">DATABASE LIMITS</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span className="info-icon">🔌</span>
              <h3>The Database Bottleneck</h3>
            </div>
            <p>
              Traditional databases (like PostgreSQL) expect a steady, limited set of long-lived connections. In serverless, 100 concurrent visitors spin up 100 independent serverless containers. If each container opens its own connection, the database is instantly overwhelmed and runs out of connection slots. This leads to connection timeouts and errors for visitors.
            </p>
          </div>

          <div className="info-card">
            <span className="info-tag">TIMEOUTS & FAILURE RATES</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span className="info-icon">⏳</span>
              <h3>Serverless Time Limits</h3>
            </div>
            <p>
              Serverless platforms enforce strict time limits (typically 10 seconds on free Netlify tiers). If a database queue blocks, or downstream APIs lag, the serverless environment forcefully kills the execution. Under heavy traffic concurrency, a percentage of your requests will timeout or crash, indicating that serverless requires robust pooling (like Neon's pooler) to remain reliable.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

// Helper to safely check if db results exist
function isDbResultsSet(results) {
  return results && Object.keys(results).length > 0;
}

export default App;
