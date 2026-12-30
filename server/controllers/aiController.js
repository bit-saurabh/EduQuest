const Groq = require('groq-sdk');
const mongoose = require('mongoose');
const Day = require('../models/Day');
const Goal = require('../models/Goal');
// Set GROQ_MODEL in the environment to switch models without a code change.
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

const getGroqClient = () => {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set in environment variables.');
  }
  return new Groq({ apiKey: process.env.GROQ_API_KEY });
};

// Helper: clean and parse JSON from AI response
const parseAIResponse = (text) => {
  // Strip markdown code blocks
  let cleaned = text
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();

  // Try direct parse first
  try {
    return JSON.parse(cleaned);
  } catch (_) {}

  // Try extracting JSON object
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch (_) {}
  }

  // Try extracting JSON array
  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket !== -1) {
    try {
      return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1));
    } catch (_) {}
  }

  throw new Error('Could not parse JSON from AI response');
};

const toCleanString = (value) => (typeof value === 'string' ? value.trim() : '');

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isJsonTruncatedError = (error) => {
  const code = error?.code || error?.error?.code || error?.error?.error?.code;
  return code === 'json_validate_failed';
};

const getHeaderValue = (headers, name) => {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name) || headers.get(name.toLowerCase()) || null;
  }
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
};

const getRateLimitMessage = (error) => {
  const details = [
    error?.message,
    error?.error?.message,
    error?.error?.error?.message
  ]
    .filter((part) => typeof part === 'string')
    .join(' ')
    .toLowerCase();

  const retryAfterRaw = getHeaderValue(error?.headers, 'retry-after');
  const retryAfterSeconds = retryAfterRaw !== null ? Number(retryAfterRaw) : NaN;

  const isDailyLimit =
    details.includes('per day') ||
    details.includes('(tpd)') ||
    details.includes('(rpd)') ||
    (Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 3600);

  if (isDailyLimit) {
    return 'Daily AI rate limit reached. Please try again tomorrow.';
  }

  const isMinuteLimit =
    details.includes('per minute') ||
    details.includes('(tpm)') ||
    details.includes('(rpm)') ||
    (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 && retryAfterSeconds <= 120);

  if (isMinuteLimit) {
    return 'AI rate limit reached. Please wait a minute and try again.';
  }

  return 'AI rate limit reached. Please try again later.';
};

// Helper: enforce the v2 lesson schema
const normalizeLesson = (raw, fallbackTopic = '') => {
  const source = isPlainObject(raw) ? raw : {};

  const key_points = Array.isArray(source.key_points)
    ? source.key_points
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : [];

  const rawExample = isPlainObject(source.example) ? source.example : {};
  const example = {
    title: toCleanString(rawExample.title),
    problem: toCleanString(rawExample.problem),
    walkthrough: toCleanString(rawExample.walkthrough),
    code: toCleanString(rawExample.code)
  };

  const steps = Array.isArray(source.steps)
    ? source.steps
        .filter(isPlainObject)
        .map((item) => ({
          title: toCleanString(item.title),
          action: toCleanString(item.action),
          expected_result: toCleanString(item.expected_result),
          code: toCleanString(item.code)
        }))
        .filter((step) => step.title || step.action)
    : [];

  const mistakes = Array.isArray(source.mistakes)
    ? source.mistakes
        .filter(isPlainObject)
        .map((item) => ({
          mistake: toCleanString(item.mistake),
          fix: toCleanString(item.fix)
        }))
        .filter((item) => item.mistake || item.fix)
    : [];

  const self_check = Array.isArray(source.self_check)
    ? source.self_check
        .filter(isPlainObject)
        .map((item) => ({
          question: toCleanString(item.question),
          answer: toCleanString(item.answer)
        }))
        .filter((item) => item.question || item.answer)
    : [];

  return {
    version: 2,
    topic: toCleanString(source.topic) || toCleanString(fallbackTopic),
    summary: toCleanString(source.summary),
    key_points,
    example,
    steps,
    mistakes,
    self_check
  };
};

// POST /api/ai/generate-roadmap
const generateRoadmap = async (req, res) => {
  try {
    const { goal, durationDays, difficulty, dailyTimeMinutes } = req.body;

    if (!goal || !durationDays) {
      return res.status(400).json({ message: 'Goal and duration are required.' });
    }

    if (durationDays > 90) {
      return res.status(400).json({ message: 'Maximum roadmap duration is 90 days.' });
    }

    const minutes = dailyTimeMinutes === undefined || dailyTimeMinutes === null ? 60 : Number(dailyTimeMinutes);
    if (!Number.isFinite(minutes) || minutes < 15 || minutes > 600) {
      return res.status(400).json({ message: 'Daily time must be between 15 and 600 minutes.' });
    }

    const groq = getGroqClient();

    // Groq free tier: 8,000 tokens per minute for gpt-oss-120b (prompt + output).
    // Fewer quiz questions for longer roadmaps so the output fits.
    const quizCount = durationDays <= 10 ? 3 : durationDays <= 18 ? 2 : 1;
    const sessions = Math.max(2, Math.ceil(minutes / 60));
    const intensive = durationDays * sessions <= 30;
    // The extra 1,000 leaves room for the model's reasoning tokens.
    const maxTokens = intensive
      ? Math.min(6000, 1500 + durationDays * sessions * 150)
      : Math.min(6500, 1000 + durationDays * 350);
    const topicRule = intensive
      ? `Exactly ${sessions} topics per day, together covering theory, practice, safety and troubleshooting`
      : '2-3 topics per day (keep topic names short)';

    const completion = await groq.chat.completions.create({
      model: MODEL,
      reasoning_effort: 'low',
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You are a learning coach. Respond with valid JSON only. No markdown, no code blocks. Raw JSON only.'
        },
        {
          role: 'user',
          content: `Generate a ${durationDays}-day learning roadmap.

Goal: "${goal}"
Difficulty: ${difficulty || 'Intermediate'}
Daily time: ${minutes} minutes

JSON schema:
{"goal":"string","duration_days":number,"roadmap":[{"day":number,"title":"string","topics":["topic1","topic2"],"task":"string","estimated_time_minutes":number,"quiz":[{"question":"string","options":["A. opt","B. opt","C. opt","D. opt"],"answer":"string"}]}]}

Rules:
- Exactly ${durationDays} day entries
- ${topicRule}
- Exactly ${quizCount} quiz question(s) per day
- Answer must exactly match one option
- Build progressively from basics to advanced`
        }
      ],
      temperature: 0.7,
      max_tokens: maxTokens,
    });

    const choice = completion.choices[0];
    if (choice?.finish_reason === 'length') {
      return res.status(502).json({
        message: 'The roadmap response was too long and got cut off. Try a shorter duration or fewer daily minutes.'
      });
    }

    const responseText = choice?.message?.content || '';

    let parsed;
    try {
      parsed = parseAIResponse(responseText);
    } catch (parseError) {
      console.error('AI response parse error:', parseError);
      return res.status(502).json({ message: 'AI returned malformed data. Please try again.' });
    }

    if (!parsed.roadmap || !Array.isArray(parsed.roadmap)) {
      return res.status(502).json({ message: 'AI returned invalid roadmap structure.' });
    }

    const sanitizedRoadmap = parsed.roadmap.map((day, index) => ({
      day: day.day || index + 1,
      title: day.title || `Day ${index + 1}`,
      topics: Array.isArray(day.topics) ? day.topics : [],
      task: day.task || '',
      estimated_time_minutes: minutes,
      quiz: Array.isArray(day.quiz) ? day.quiz.filter(q => q.question && q.options && q.answer) : []
    }));

    res.status(200).json({
      roadmap: sanitizedRoadmap,
      goal: parsed.goal || goal,
      duration_days: durationDays
    });

  } catch (error) {
    console.error('Generate roadmap error:', error);
    if (isJsonTruncatedError(error)) {
      return res.status(502).json({
        message: 'The roadmap response was too long and got cut off. Try a shorter duration or fewer daily minutes.'
      });
    }
    if (error.status === 413) {
      return res.status(429).json({ message: 'Request too large for free tier. Try a shorter duration (≤ 30 days) or try again later.' });
    }
    if (error.status === 429) {
      return res.status(429).json({ message: getRateLimitMessage(error) });
    }
    res.status(500).json({ message: 'Failed to generate roadmap. Please try again.' });
  }
};

// POST /api/ai/generate-content
const generateStudyContent = async (req, res) => {
  try {
    const { topic, context, goal, difficulty, minutes, dayId, regenerate } = req.body;

    if (!topic || typeof topic !== 'string' || !topic.trim()) {
      return res.status(400).json({ message: 'Topic is required.' });
    }

    const cleanTopic = topic.trim();
    const shouldRegenerate = regenerate === true;

    let day = null;
    let existingIndex = -1;

    if (dayId) {
      if (!mongoose.Types.ObjectId.isValid(dayId)) {
        return res.status(400).json({ message: 'Invalid dayId.' });
      }

      day = await Day.findById(dayId);
      if (!day) {
        return res.status(404).json({ message: 'Day not found.' });
      }

      const ownerGoal = await Goal.findOne({ _id: day.goalId, userId: req.user._id });
      if (!ownerGoal) {
        return res.status(403).json({ message: 'Not authorized.' });
      }

      existingIndex = day.lessons.findIndex(
        (lesson) => lesson.topic.trim().toLowerCase() === cleanTopic.toLowerCase()
      );

      if (existingIndex !== -1 && !shouldRegenerate) {
        return res.status(200).json(day.lessons[existingIndex].content);
      }
    }

    const groq = getGroqClient();

    const completion = await groq.chat.completions.create({
      model: MODEL,
      reasoning_effort: 'low',
      messages: [
        {
          role: 'system',
          content: 'You are an expert educator for any subject. Respond with valid JSON only. Plain text only inside string values — no markdown, no code fences, no bullet symbols. Raw JSON only.'
        },
        {
          role: 'user',
          content: `Write a detailed lesson on the following topic tailored for a ${difficulty || 'Intermediate'} learner with ${minutes ? `${minutes} minutes` : 'a full study session'} to study.

Topic: "${cleanTopic}"
${goal ? `Goal: "${goal}"` : ''}
${context ? `Context: "${context}"` : ''}

Return valid JSON with EXACTLY these keys:
{
  "version": 2,
  "topic": "string",
  "summary": "string",
  "key_points": ["string"],
  "example": {
    "title": "string",
    "problem": "string",
    "walkthrough": "string",
    "code": "string"
  },
  "steps": [
    {
      "title": "string",
      "action": "string",
      "expected_result": "string",
      "code": "string"
    }
  ],
  "mistakes": [
    {
      "mistake": "string",
      "fix": "string"
    }
  ],
  "self_check": [
    {
      "question": "string",
      "answer": "string"
    }
  ]
}

Rules:
- Always set "version" to 2
- "summary": 2-3 paragraphs explaining how and why the topic works
- "key_points": 6-8 detailed points
- "example": one concrete worked example suited to the subject (title, problem, walkthrough, code)
- "steps": 4-6 step-by-step practice items with clear action and expected_result
- "code": "" unless the topic genuinely needs code; when needed, plain code text only with no backticks
- "mistakes": 3-5 common mistakes with fixes
- "self_check": 3-5 self-check questions with answers
- Plain text only inside all strings — no markdown, no asterisks, no backticks
- Do not add or rename any keys`
        }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.7,
      max_tokens: 3500,
    });

    const choice = completion.choices[0];
    if (choice?.finish_reason === 'length') {
      return res.status(502).json({
        message: 'The lesson response was too long and got cut off. Please try again.'
      });
    }

    const responseText = choice?.message?.content || '';

    let parsed;
    try {
      parsed = parseAIResponse(responseText);
    } catch (parseError) {
      console.error('Content parse error:', parseError);
      return res.status(502).json({ message: 'AI returned malformed content. Please try again.' });
    }

    const lesson = normalizeLesson(parsed, cleanTopic);
    if (!lesson.summary || lesson.steps.length === 0) {
      return res.status(502).json({ message: 'AI returned incomplete lesson content. Please try again.' });
    }

    if (day) {
      if (existingIndex !== -1) {
        day.lessons[existingIndex].topic = cleanTopic;
        day.lessons[existingIndex].content = lesson;
        day.markModified('lessons');
      } else {
        day.lessons.push({ topic: cleanTopic, content: lesson });
      }
      await day.save();
    }

    res.status(200).json(lesson);

  } catch (error) {
    console.error('Generate content error:', error);
    if (isJsonTruncatedError(error)) {
      return res.status(502).json({
        message: 'The lesson response was too long and got cut off. Please try again.'
      });
    }
    if (error.status === 413) {
      return res.status(429).json({ message: 'Request too large for free tier. Please try again later.' });
    }
    if (error.status === 429) {
      return res.status(429).json({ message: getRateLimitMessage(error) });
    }
    res.status(500).json({ message: 'Failed to generate study content. Please try again.' });
  }
};

module.exports = { generateRoadmap, generateStudyContent };
