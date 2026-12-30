import { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../services/api';

export default function StudyContent() {
  const { goalId, dayId } = useParams();

  const [goal, setGoal] = useState(null);
  const [day, setDay] = useState(null);
  const [selectedTopic, setSelectedTopic] = useState(null);
  const [content, setContent] = useState(null);
  const [revealedChecks, setRevealedChecks] = useState({});
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState('');
  const requestIdRef = useRef(0);

  useEffect(() => {
    const fetchDay = async () => {
      try {
        const res = await api.get(`/goals/${goalId}`);
        setGoal(res.data.goal);
        const dayData = res.data.days.find(d => d._id === dayId);
        if (dayData) {
          setDay(dayData);
          if (dayData.topics?.length > 0) {
            setSelectedTopic(dayData.topics[0]);
          }
        }
      } catch (err) {
        setError('Failed to load day data.');
      } finally {
        setInitialLoading(false);
      }
    };
    fetchDay();
    return () => {
      requestIdRef.current += 1;
    };
  }, [goalId, dayId]);

  const handleExplain = async (topic, regenerate = false) => {
    const requestId = ++requestIdRef.current;
    setSelectedTopic(topic);
    setContent(null);
    setRevealedChecks({});
    setError('');
    setLoading(true);
    const topicCount = day?.topics?.length || 1;
    const minutes = day?.estimatedTimeMinutes
      ? Math.round(day.estimatedTimeMinutes / topicCount)
      : undefined;
    const payload = {
      topic,
      dayId,
      context: day?.title,
      goal: goal?.title,
      difficulty: goal?.difficulty,
      minutes
    };
    if (regenerate) {
      payload.regenerate = true;
    }
    try {
      const res = await api.post('/ai/generate-content', payload);
      if (requestId !== requestIdRef.current) return;
      setContent(res.data);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setError(err.response?.data?.message || 'Failed to generate content. Try again.');
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const toggleSelfCheck = (index) => {
    setRevealedChecks(prev => ({ ...prev, [index]: !prev[index] }));
  };

  if (initialLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="spinner" style={{ width: 32, height: 32, borderWidth: 3 }}></div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      {/* Header */}
      <div className="mb-8">
        <Link to={`/goals/${goalId}`} className="text-xs text-slate-500 hover:text-slate-300 font-display transition-colors">
          ← Back to Goal
        </Link>
        <h1 className="page-title mt-4">Study Topics</h1>
        {day && (
          <p className="text-slate-500 text-sm mt-1">Day {day.dayNumber} — {day.title}</p>
        )}
      </div>

      <div className="grid md:grid-cols-3 gap-6">
        {/* Topic list */}
        <div className="md:col-span-1">
          <div className="glass-card p-4">
            <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-3">Topics</p>
            <div className="space-y-1.5">
              {day?.topics?.map((topic, i) => (
                <button
                  key={i}
                  onClick={() => handleExplain(topic)}
                  className="w-full text-left p-3 rounded-xl text-sm transition-all duration-150"
                  style={selectedTopic === topic ? {
                    background: 'rgba(0, 245, 160, 0.1)',
                    border: '1px solid rgba(0, 245, 160, 0.25)',
                    color: '#00f5a0'
                  } : {
                    background: 'transparent',
                    border: '1px solid transparent',
                    color: '#94a3b8'
                  }}
                >
                  <span className="font-medium">{topic}</span>
                </button>
              ))}
            </div>

            {day?.topics?.length === 0 && (
              <p className="text-sm text-slate-600">No topics available.</p>
            )}
          </div>
        </div>

        {/* Content area */}
        <div className="md:col-span-2 min-w-0">
          {!selectedTopic && (
            <div className="glass-card p-8 text-center">
              <p className="text-3xl mb-3">📖</p>
              <p className="text-slate-400 font-display">Select a topic to get an AI explanation</p>
            </div>
          )}

          {selectedTopic && !content && !loading && (
            <div className="glass-card p-8 text-center">
              <p className="text-2xl mb-3">💡</p>
              <p className="text-white font-display font-semibold mb-2">{selectedTopic}</p>
              <p className="text-slate-400 text-sm mb-6">Click to get an AI-powered explanation of this topic.</p>
              <button onClick={() => handleExplain(selectedTopic)} className="btn-primary">
                Explain This Topic
              </button>
            </div>
          )}

          {loading && (
            <div className="glass-card p-10 text-center">
              <div className="flex justify-center mb-4">
                <div className="spinner" style={{ width: 36, height: 36, borderWidth: 3 }}></div>
              </div>
              <p className="text-slate-400 font-display text-sm">Generating explanation for<br /><span className="text-white font-semibold">"{selectedTopic}"</span></p>
            </div>
          )}

          {error && (
            <div className="glass-card p-6">
              <p className="text-red-400 font-display text-sm mb-3">{error}</p>
              <button onClick={() => handleExplain(selectedTopic)} className="btn-secondary text-sm">Try Again</button>
            </div>
          )}

          {content && !loading && (
            <div className="space-y-4 animate-fade-up min-w-0">
              {/* Overview */}
              <div className="glass-card p-4 sm:p-6">
                <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-2">Overview</p>
                <h2 className="text-xl font-bold font-display text-white mb-3 break-words">{content.topic}</h2>
                <p className="text-slate-300 text-sm leading-relaxed whitespace-pre-line break-words">{content.summary}</p>
              </div>

              {/* Key Points */}
              {content.key_points?.length > 0 && (
                <div className="glass-card p-4 sm:p-6">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-3">Key Points</p>
                  <ul className="space-y-2.5">
                    {content.key_points.map((point, i) => (
                      <li key={i} className="flex items-start gap-3">
                        <div className="w-5 h-5 rounded-md flex items-center justify-center text-xs font-mono font-bold shrink-0 mt-0.5"
                          style={{ background: 'rgba(0, 245, 160, 0.1)', color: '#00f5a0' }}>
                          {i + 1}
                        </div>
                        <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line break-words min-w-0">{point}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Worked Example */}
              {content.example && (content.example.title || content.example.problem || content.example.walkthrough || (content.example.code && content.example.code.trim() !== '')) && (
                <div className="glass-card p-4 sm:p-6 min-w-0">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-3">Worked Example</p>
                  {content.example.title && (
                    <h3 className="text-sm font-semibold font-display text-white mb-2 break-words">{content.example.title}</h3>
                  )}
                  {content.example.problem && (
                    <div className="mb-2.5">
                      <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-1">Problem</p>
                      <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line break-words">{content.example.problem}</p>
                    </div>
                  )}
                  {content.example.code && content.example.code.trim() !== '' && (
                    <pre
                      className="my-2.5 p-3 rounded-lg text-xs font-mono text-slate-200 overflow-x-auto max-w-full whitespace-pre"
                      style={{ background: '#0a0a0f', border: '1px solid #1e1e2e' }}
                    >
                      <code>{content.example.code}</code>
                    </pre>
                  )}
                  {content.example.walkthrough && (
                    <div className={content.example.problem || (content.example.code && content.example.code.trim() !== '') ? 'mt-2.5 pt-2.5 divider' : ''}>
                      <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-1">Walkthrough</p>
                      <p className="text-sm text-slate-400 leading-relaxed whitespace-pre-line break-words">{content.example.walkthrough}</p>
                    </div>
                  )}
                </div>
              )}

              {/* Practice */}
              {content.steps?.length > 0 && (
                <div className="glass-card p-4 sm:p-6 min-w-0">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-3">Practice</p>
                  <div className="space-y-3">
                    {content.steps.map((step, i) => (
                      <div key={i} className="p-3 sm:p-4 rounded-xl min-w-0" style={{ background: 'rgba(0, 245, 160, 0.03)', border: '1px solid rgba(0, 245, 160, 0.08)' }}>
                        <div className="flex items-start gap-2.5 mb-1.5">
                          <div className="w-5 h-5 rounded-md flex items-center justify-center text-xs font-mono font-bold shrink-0 mt-0.5"
                            style={{ background: 'rgba(0, 245, 160, 0.1)', color: '#00f5a0' }}>
                            {i + 1}
                          </div>
                          <p className="text-sm font-semibold font-display text-white break-words min-w-0">{step.title}</p>
                        </div>
                        {step.action && (
                          <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line break-words">{step.action}</p>
                        )}
                        {step.code && step.code.trim() !== '' && (
                          <pre
                            className="mt-2.5 p-3 rounded-lg text-xs font-mono text-slate-200 overflow-x-auto max-w-full whitespace-pre"
                            style={{ background: '#0a0a0f', border: '1px solid #1e1e2e' }}
                          >
                            <code>{step.code}</code>
                          </pre>
                        )}
                        {step.expected_result && (
                          <div className="mt-2.5 pt-2.5 divider">
                            <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-1">Expected Result</p>
                            <p className="text-sm text-slate-400 leading-relaxed whitespace-pre-line break-words">{step.expected_result}</p>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Common Mistakes */}
              {content.mistakes?.length > 0 && (
                <div className="glass-card p-4 sm:p-6">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-3">Common Mistakes</p>
                  <div className="space-y-3">
                    {content.mistakes.map((item, i) => (
                      <div key={i} className="p-3 sm:p-4 rounded-xl" style={{ background: 'rgba(255, 71, 87, 0.05)', border: '1px solid rgba(255, 71, 87, 0.15)' }}>
                        <p className="text-sm text-red-400 font-medium leading-relaxed whitespace-pre-line break-words">{item.mistake}</p>
                        {item.fix && (
                          <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line break-words mt-2 pt-2 divider">
                            <span style={{ color: '#00f5a0' }} className="font-semibold font-display">Fix: </span>
                            {item.fix}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Self-Check */}
              {content.self_check?.length > 0 && (
                <div className="glass-card p-4 sm:p-6">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-display mb-3">Self-Check</p>
                  <div className="space-y-3">
                    {content.self_check.map((item, i) => (
                      <div key={i} className="p-3 sm:p-4 rounded-xl" style={{ background: 'rgba(30, 30, 46, 0.4)', border: '1px solid #1e1e2e' }}>
                        <p className="text-sm text-white leading-relaxed whitespace-pre-line break-words">{item.question}</p>
                        <button
                          type="button"
                          onClick={() => toggleSelfCheck(i)}
                          className="btn-ghost text-xs px-3 py-1.5 mt-2"
                          style={{ border: '1px solid #1e1e2e' }}
                        >
                          {revealedChecks[i] ? 'Hide Answer' : 'Show Answer'}
                        </button>
                        {revealedChecks[i] && (
                          <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line break-words mt-2 pt-2 divider">
                            {item.answer}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <button
                onClick={() => handleExplain(selectedTopic, true)}
                className="btn-ghost text-sm w-full justify-center mt-2"
              >
                ↺ Regenerate Explanation
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
