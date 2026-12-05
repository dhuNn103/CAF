async callGemini(prompt) {
    if (!config.GEMINI_API_KEY) {
      const error = new Error('Chatbot Gemini chưa được cấu hình API key.');
      error.code = 'GEMINI_NOT_CONFIGURED';
      throw error;
    }

    const model = String(config.GEMINI_MODEL || 'gemini-3.5-flash-lite').replace(/^models\//, '').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.GEMINI_API_KEY)}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    if (timeout.unref) timeout.unref();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }]
            }
          ],
          generationConfig: {
            temperature: 0.4,
            responseMimeType: 'application/json'
          }
        }),
        signal: controller.signal
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = payload && payload.error && payload.error.message
          ? String(payload.error.message).slice(0, 300)
          : `HTTP ${response.status}`;
        const error = new Error(`Gemini API trả về lỗi: ${detail}`);
        error.code = 'GEMINI_UPSTREAM_ERROR';
        error.status = response.status;
        throw error;
      }

      const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
      const pieces = [];
      for (const candidate of candidates) {
        const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
          ? candidate.content.parts
          : [];
        for (const part of parts) {
          if (part && !part.thought && typeof part.text === 'string' && part.text.trim()) {
            pieces.push(part.text.trim());
          }
        }
      }

      if (pieces.length) return pieces.join('\n').trim();
      throw new Error(`Gemini không trả về nội dung văn bản hợp lệ. Raw: ${JSON.stringify(payload).slice(0, 300)}`);
    } finally {
      clearTimeout(timeout);
    }
  }