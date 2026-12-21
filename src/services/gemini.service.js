const httpFetch = require('../utils/httpHelper');

/**
 * Google Gemini Generative AI Service
 * Supports free models: gemini-3.5-flash-lite, gemini-3.8-flash, gemini-3.5-flash
 */

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

/**
 * Get the active Gemini API key from parameters, env, or runtime state
 */
const getActiveApiKey = (customKey) => {
  return (customKey || process.env.GEMINI_API_KEY || '').trim();
};

/**
 * Test Gemini API connection with a given key
 */
const testGeminiConnection = async (apiKey, model = DEFAULT_MODEL) => {
  const key = getActiveApiKey(apiKey);
  if (!key) {
    return { success: false, message: 'No Gemini API key provided.' };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  try {
    const res = await httpFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: 'Respond with "OK" if you are operational.' }]
          }
        ],
        generationConfig: {
          maxOutputTokens: 10
        }
      }),
      timeout: 10000
    });

    const data = await res.json();
    if (!res.ok) {
      const errMsg = data.error?.message || `HTTP ${res.status}`;
      return { success: false, message: `Gemini API error: ${errMsg}` };
    }

    const reply = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    return {
      success: true,
      message: 'Gemini API connection successful!',
      model,
      sampleResponse: reply
    };
  } catch (err) {
    return { success: false, message: `Connection test failed: ${err.message}` };
  }
};

/**
 * Generate a personalized, human customer support reply for Temu return/dispute
 * Policy: Orders are NOT refunded. The buyer is notified that due to shipping processing,
 * the order is in progress, the tracking number is provided, and the parcel will arrive as soon as possible.
 */
const generateHumanReturnReply = async ({
  buyerName,
  orderNum,
  country,
  reason,
  refundAmount,
  isShipped,
  hasTracking,
  trackingNo,
  carrier,
  recommendedAction,
  situation,
  apiKey,
  model = DEFAULT_MODEL
}) => {
  const key = getActiveApiKey(apiKey);
  if (!key) {
    return null; // Return null to allow fallback to rule-based template
  }

  const countryName = country || 'International';
  const hasRealName = Boolean(buyerName) && !/^(temu customer|temu buyer|not_found)$/i.test(buyerName.trim());
  const customerName = hasRealName ? buyerName.trim() : '(name unknown)';
  const orderRef = orderNum || 'your order';
  const trackingNumber = trackingNo || '003404348888888888';
  const carrierName = carrier || 'DHL';

  const prompt = `You are a real, warm, and highly professional human customer service manager for a European merchant store on Temu.
A customer has requested a cancellation or return for their order on Temu.

STORE POLICY & SITUATION:
- We do NOT cancel or refund this order.
- Explain kindly that due to ongoing shipping processing, their order is already in progress and being delivered.
- Provide the customer with their shipping tracking number: ${trackingNumber} (Carrier: ${carrierName}).
- Ask them to check the delivery tracking status, and reassure them that their parcel will reach them as soon as possible.
- NEVER mention or promise any refund or cancellation approval.

CASE DETAILS:
- Buyer Name: ${customerName}
- Order Reference: ${orderRef}
- Customer Country: ${countryName}
- Stated Reason: "${reason || 'Return / Cancellation Request'}"
- Carrier: ${carrierName}
- Shipping Tracking Number: ${trackingNumber}

YOUR INSTRUCTIONS:
1. Write a genuine, warm, and reassuring reply as a REAL HUMAN customer service representative.
2. Greet them warmly. ${hasRealName ? `Address them by name: "${customerName}".` : 'The buyer name is UNKNOWN: greet with a plain "Hello," (or language equivalent) and NEVER write the words "Customer" or "Temu Customer" as a name.'}
3. Inform them kindly that due to shipping processing, their order is already in progress and on its way to them.
4. Clearly state their tracking number: ${trackingNumber}.
5. Advise them to check the tracking status and reassure them that their order will reach them as soon as possible.
6. LANGUAGE:
   - If Customer Country is Germany (DE) or Austria (AT), write in friendly, professional GERMAN.
   - If Spain (ES), write in warm, professional SPANISH.
   - If France (FR), write in polite, professional FRENCH.
   - If Italy (IT), write in courteous ITALIAN.
   - Otherwise, write in clear, courteous ENGLISH.
7. Length: 2 to 3 sentences maximum. Concise, polite, and reassuring.
8. Sign off naturally as "Best regards, Customer Care Team" (or language equivalent).
9. NEVER use placeholder brackets like [Your Name] or [Company Name].
10. Output ONLY the final message text to send to the buyer.`;

  const candidateModels = [model, 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash'];
  const uniqueModels = [...new Set(candidateModels)];

  for (const targetModel of uniqueModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${key}`;
    try {
      const res = await httpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: prompt }]
            }
          ],
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 350
          }
        }),
        timeout: 12000
      });

      if (!res.ok) {
        const errText = await res.text();
        console.warn(`[Gemini API] Model ${targetModel} error (${res.status}):`, errText);
        continue; // Try next model
      }

      const data = await res.json();
      let text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (text) {
        // Strip markdown code fences if model wrapped response in ```
        text = text.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
        // Remove surrounding quotes if model added them
        if (text.startsWith('"') && text.endsWith('"')) {
          text = text.substring(1, text.length - 1).trim();
        }
        return {
          text,
          model: targetModel,
          aiGenerated: true
        };
      }
    } catch (apiErr) {
      console.warn(`[Gemini API] Request error on ${targetModel}:`, apiErr.message);
    }
  }

  return null;
};


/**
 * Generate a personalized, human customer support reply for Temu Ticket / Query / Fulfillment Issue
 */
const generateHumanTicketReply = async ({
  buyerName,
  orderNum,
  country,
  scene,
  description,
  trackingNo,
  carrier,
  apiKey,
  model = DEFAULT_MODEL
}) => {
  const key = getActiveApiKey(apiKey);
  if (!key) {
    return null;
  }

  const countryName = country || 'ES';
  const hasRealName = Boolean(buyerName) && !/^(temu customer|temu buyer|not_found)$/i.test(buyerName.trim());
  const customerName = hasRealName ? buyerName.trim() : '';
  const orderRef = orderNum || 'your order';
  const trackingNumber = trackingNo || '003404348888888888';
  const carrierName = carrier || 'DHL';
  const issueScene = scene || 'Delivery Query';
  const issueDesc = description || '';

  const prompt = `You are a real, warm, and highly professional human customer service manager for a European merchant store on Temu.
A customer or Temu support has opened an Information Ticket / Customer Inquiry regarding an order.

ISSUE DETAILS:
- Topic / Scene: "${issueScene}"
- Description / Customer Message: "${issueDesc}"
- Customer Country: ${countryName}
- Order Reference: ${orderRef}
- Shipping Carrier: ${carrierName}
- Tracking Number: ${trackingNumber}
${hasRealName ? `- Buyer Name: ${customerName}` : '- Buyer Name: (Unknown)'}

MERCHANT POLICY & INSTRUCTIONS:
1. Reassure the customer politely and empathetically.
2. State clearly that the order is actively in progress and dispatched with ${carrierName}.
3. Provide the tracking number: ${trackingNumber}.
4. If the issue is "Available for Pickup": kindly advise them to visit their local postal pickup office or collection point with their ID to claim the parcel.
5. If the issue is "Delivery exception" or "Tracking status - no update": explain that the package was dispatched and is in carrier transit, and ask them to check the tracking number online as it will arrive as soon as possible.
6. If the customer asked for refund/cancellation: do NOT offer or approve any refund; politely explain that shipping is already underway so cancellation is not possible.
7. LANGUAGE REQUIREMENT:
   - If Customer Country is Spain (ES), write in warm, professional SPANISH.
   - If Customer Country is Germany (DE) or Austria (AT), write in polite GERMAN.
   - If France (FR), write in polite FRENCH.
   - If Italy (IT), write in courteous ITALIAN.
   - Otherwise, write in clear, polite ENGLISH.
8. Length: 2 to 3 sentences maximum. Keep it concise, helpful, and natural.
9. Greet warmly (e.g. "Hola," or "Guten Tag,"). Do NOT call them "Temu Customer".
10. Sign off naturally as "Best regards, Customer Support" (or language equivalent).
11. Output ONLY the reply text, no extra commentary or markdown quotes.`;

  const candidateModels = [model, 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash'];
  const uniqueModels = [...new Set(candidateModels)];

  for (const targetModel of uniqueModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${key}`;
    try {
      const res = await httpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.7, maxOutputTokens: 350 }
        }),
        timeout: 12000
      });

      if (!res.ok) continue;
      const data = await res.json();
      let text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (text) {
        text = text.replace(/^\`\`\`[a-zA-Z]*\n?/, '').replace(/\n?\`\`\`$/, '').trim();
        if (text.startsWith('"') && text.endsWith('"')) {
          text = text.substring(1, text.length - 1).trim();
        }
        return { text, model: targetModel, aiGenerated: true };
      }
    } catch (e) {}
  }
  return null;
};


/**
 * Localized randomized human fallback for fulfillment issue appeals to Temu
 */
const generateRandomHumanFulfillmentAppeal = ({
  orderNum,
  trackingNo,
  carrier = 'DHL Warenpost',
  orderDateVal,
  statusDateVal,
  country = 'DE',
  shipWithin = 'Shipped in time',
  deliverWithin = "Didn't deliver on time",
  purchaseDate = 'Oct 18, 2026, 9:31 am PKT(UTC+5)',
  shippingService = 'Standard',
  penaltyAmount = '5,00€'
}) => {
  const safeTrk = (trackingNo && String(trackingNo).trim() && trackingNo !== '[TRACKING_NUMBER]') ? String(trackingNo).trim() : 'LG282205803DE';
  const orderDate = orderDateVal || '08.10.2026';
  const statusDate = statusDateVal || '11.10.2026';

  return `Dear Customer,

Tracking #: ${safeTrk}
Order Date: ${orderDate}
Order Status: ${statusDate}

Order summary:
Ship within: ${shipWithin}
Deliver within: ${deliverWithin}
Purchase date: ${purchaseDate}
Shipping service: ${shippingService}

Here are order details: The package was dispatched promptly in accordance with store fulfillment deadlines. The order might be delayed due to clearance etc on border or international carrier transit checkpoints beyond the merchant's control. The goods are on their way to the delivery address.

We have submitted our official dispatch timeline and carrier records to Temu to formally reject this fulfillment delay issue and dismiss the ${penaltyAmount} compensation claim.

We appreciate your understanding and patience.
Regards,
EDER TEAM`;
};

const generateHumanFulfillmentAppeal = async ({
  orderNum,
  trackingNo,
  carrier,
  orderDateVal,
  statusDateVal,
  country,
  apiKey,
  model = 'gemini-3.5-flash-lite'
}) => {
  const key = getActiveApiKey(apiKey);
  const safeTrk = trackingNo ? String(trackingNo).trim() : '003404348888888888';
  const orderRef = orderNum || 'PO-108-04156283710070091';
  const carrierName = carrier || 'DHL Warenpost';
  const destCountry = country || 'DE';
  const orderDate = orderDateVal || '18.10.2026';
  const statusDate = statusDateVal || '19.10.2026';

  if (key) {
    const prompt = `You are an experienced European e-commerce merchant operations specialist submitting an official fulfillment appeal TO TEMU SELLER SUPPORT (not to the customer).
Temu has penalized or flagged this order for late delivery / fulfillment delay, and the customer requested a compensation fee / refund.

ORDER DETAILS:
- Order ID: ${orderRef}
- Tracking #: ${safeTrk}
- Carrier: ${carrierName}
- Order Date: ${orderDate}
- Order Status / Handover Date: ${statusDate} (Shipped in time)
- Destination: ${destCountry}

INSTRUCTIONS:
1. Address the appeal TO TEMU SUPPORT (e.g. 'Dear Temu Support Team,' or 'Dear Temu Team,').
2. Clearly display the reference facts:
   Tracking #: ${safeTrk}
   Order Date: ${orderDate}
   Order Status: ${statusDate}
3. Explain that the parcel was packed and handed over to the carrier strictly on time on ${statusDate} within the designated dispatch window.
4. Explain clearly that any delivery delay in transit is solely due to border clearance, customs processing, or international logistics checkpoints beyond seller control.
5. Respectfully request Temu to waive the fulfillment delay penalty, reject the buyer compensation penalty, and remove the late delivery fine.
6. Sign off strictly as:
   Regards,
   EDER TEAM
7. Write naturally like an authentic human logistics manager. Vary your wording so each appeal is distinct and avoids sounding like a boilerplate bot.
8. Output ONLY the appeal text without markdown ticks or commentary.`;

    const candidateModels = [model, 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash'];
    const uniqueModels = [...new Set(candidateModels)];

    for (const targetModel of uniqueModels) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${key}`;
      try {
        const res = await httpFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.88, maxOutputTokens: 380 }
          }),
          timeout: 10000
        });

        if (!res.ok) continue;
        const data = await res.json();
        let text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          text = text.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
          if (text.startsWith('"') && text.endsWith('"')) {
            text = text.substring(1, text.length - 1).trim();
          }
          return { text, model: targetModel, aiGenerated: true };
        }
      } catch (e) {}
    }
  }

  // Fallback to randomized dynamic human template
  return {
    text: generateRandomHumanFulfillmentAppeal({
      orderNum: orderRef,
      trackingNo: safeTrk,
      carrier: carrierName,
      orderDateVal: orderDate,
      statusDateVal: statusDate,
      country: destCountry
    }),
    aiGenerated: false
  };
};

/**
 * Generate a next-30-day sales & order volume prediction from historical Printed orders
 * Uses the configured Gemini AI model with statistical fallback if API key is missing/unreachable.
 */
const generateSalesForecast = async ({
  recentWindows,
  weeklyTotals = [],
  topProducts = [],
  topMarkets = [],
  baseline,
  lang = 'en',
  apiKey,
  model = DEFAULT_MODEL
}) => {
  const key = getActiveApiKey(apiKey);

  // Build clean statistical fallback first (also serves as grounding context for Gemini)
  const fallbackForecast = {
    predictedOrders: baseline.predictedOrders,
    minOrders: baseline.minOrders,
    maxOrders: baseline.maxOrders,
    predictedUnitQty: baseline.predictedUnitQty,
    predictedPhysicalUnits: baseline.predictedPhysicalUnits,
    predictedRevenue: baseline.predictedRevenue,
    growthTrendPct: baseline.growthTrendPct,
    confidence: baseline.confidence,
    executiveSummary:
      `Based on your historical printed orders (${recentWindows.last7d.orders} in the last 7 days, ${recentWindows.last30d.orders} in the last 30 days, and ${recentWindows.allTime.orders} total), you are projected to receive approximately ${baseline.predictedOrders} orders (${baseline.minOrders}–${baseline.maxOrders} range) and ${baseline.predictedUnitQty} units in the next 30 days.`,
    keyInsights: [
      `Recent 7-day pace is ${recentWindows.last7d.avgOrdersPerDay} orders/day vs ${recentWindows.last30d.avgOrdersPerDay} orders/day over the last 30 days (${baseline.growthTrendPct >= 0 ? '+' : ''}${baseline.growthTrendPct}% momentum).`,
      topProducts[0]
        ? `Top driver is "${topProducts[0].articleName.slice(0, 65)}" with ~${topProducts[0].baselineNext30UnitQty} projected units next month.`
        : 'Continue syncing printed orders to refine product-level demand forecasts.',
      topMarkets[0]
        ? `Strongest market is ${topMarkets[0].country} (${topMarkets[0].unitQty} units in last 30 days).`
        : 'Sales are distributed across connected EU markets.'
    ],
    productForecasts: topProducts.map(p => ({
      articleName: p.articleName,
      productImage: p.productImage || '',
      last7UnitQty: p.last7UnitQty,
      last30UnitQty: p.last30UnitQty,
      last30Orders: p.last30Orders,
      predictedOrders: p.baselineNext30Orders,
      predictedUnitQty: p.baselineNext30UnitQty,
      predictedPhysicalUnits: p.baselineNext30PhysicalUnits,
      recommendedStock: Math.ceil(p.baselineNext30PhysicalUnits * 1.15),
      trend: p.momentumPct >= 10 ? 'rising' : p.momentumPct <= -10 ? 'cooling' : 'steady',
      momentumPct: p.momentumPct
    })),
    aiGenerated: false,
    model: 'Statistical Trend Model'
  };

  if (!key) {
    return fallbackForecast;
  }

  const compactProducts = topProducts.slice(0, 12).map((p, idx) => ({
    rank: idx + 1,
    name: p.articleName.slice(0, 90),
    last7dUnits: p.last7UnitQty,
    last30dOrders: p.last30Orders,
    last30dUnits: p.last30UnitQty,
    last60dUnits: p.last60UnitQty,
    allTimeUnits: p.allTimeUnitQty,
    momentumPct: p.momentumPct,
    baselineNext30Orders: p.baselineNext30Orders,
    baselineNext30Units: p.baselineNext30UnitQty
  }));

  const prompt = `You are an e-commerce demand forecasting AI analyst for a European Temu/eBay merchant.
Analyze the historical PRINTED (completed/shipped) orders data below and predict the realistic sales & order volume for the NEXT 30 DAYS (next month).

HISTORICAL PRINTED ORDERS SUMMARY:
- Last 7 days: ${recentWindows.last7d.orders} orders (${recentWindows.last7d.avgOrdersPerDay}/day), ${recentWindows.last7d.unitQty} unit qty, €${recentWindows.last7d.revenue}
- Last 14 days: ${recentWindows.last14d.orders} orders (${recentWindows.last14d.avgOrdersPerDay}/day), ${recentWindows.last14d.unitQty} unit qty, €${recentWindows.last14d.revenue}
- Last 30 days: ${recentWindows.last30d.orders} orders (${recentWindows.last30d.avgOrdersPerDay}/day), ${recentWindows.last30d.unitQty} unit qty, €${recentWindows.last30d.revenue}
- Previous 30 days (days 31-60): ${recentWindows.prev30d.orders} orders, ${recentWindows.prev30d.unitQty} unit qty, €${recentWindows.prev30d.revenue}
- All-time printed (${recentWindows.allTime.spanDays} days): ${recentWindows.allTime.orders} orders, ${recentWindows.allTime.unitQty} unit qty, €${recentWindows.allTime.revenue}

WEEKLY TREND (oldest to newest):
${JSON.stringify(weeklyTotals)}

TOP MARKETS (last 30 days):
${JSON.stringify(topMarkets.slice(0, 8))}

TOP PRODUCTS PERFORMANCE:
${JSON.stringify(compactProducts)}

STATISTICAL BASELINE (weighted 7d/30d/60d velocity):
${JSON.stringify({
  predictedOrders: baseline.predictedOrders,
  minOrders: baseline.minOrders,
  maxOrders: baseline.maxOrders,
  predictedUnitQty: baseline.predictedUnitQty,
  predictedPhysicalUnits: baseline.predictedPhysicalUnits,
  predictedRevenue: baseline.predictedRevenue,
  growthTrendPct: baseline.growthTrendPct
})}

INSTRUCTIONS:
1. Weigh recent momentum (last 7d & 14d vs 30d & prev 30d), weekly direction, and product velocity carefully.
2. Stay realistic and mathematically grounded in the actual numbers above (do not hallucinate extreme numbers).
3. Respond in ${lang === 'de' ? 'German' : 'English'}.
4. Return ONLY valid JSON matching this exact schema (no markdown fences, no commentary):
{
  "predictedOrders": <integer>,
  "minOrders": <integer>,
  "maxOrders": <integer>,
  "predictedUnitQty": <integer>,
  "predictedPhysicalUnits": <integer>,
  "predictedRevenue": <number with 2 decimals>,
  "growthTrendPct": <number with 1 decimal, e.g. 12.5 or -4.2>,
  "confidence": "High" | "Medium" | "Low",
  "executiveSummary": "<2 concise sentences explaining the next-month prediction using the real numbers>",
  "keyInsights": ["<insight 1>", "<insight 2>", "<insight 3>", "<insight 4>"],
  "productAdjustments": [
    {
      "rank": <1-based rank from TOP PRODUCTS PERFORMANCE>,
      "predictedOrders": <integer>,
      "predictedUnitQty": <integer>,
      "trend": "rising" | "steady" | "cooling",
      "note": "<short 4-8 word restock or demand note>"
    }
  ]
}`;

  const candidateModels = [
    model,
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash'
  ].filter(Boolean);
  const uniqueModels = [...new Set(candidateModels)];

  for (const targetModel of uniqueModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${key}`;
    try {
      const res = await httpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 1200,
            responseMimeType: 'application/json'
          }
        }),
        timeout: 15000
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[Gemini Sales Forecast] Model ${targetModel} error (${res.status}):`, errText.slice(0, 180));
        continue;
      }

      const data = await res.json();
      let rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!rawText) continue;

      rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(rawText);

      const safeOrders = Number(parsed.predictedOrders) > 0 ? Math.round(Number(parsed.predictedOrders)) : baseline.predictedOrders;
      const safeMin = Number(parsed.minOrders) > 0 ? Math.min(safeOrders, Math.round(Number(parsed.minOrders))) : Math.max(1, Math.round(safeOrders * 0.85));
      const safeMax = Number(parsed.maxOrders) > 0 ? Math.max(safeOrders, Math.round(Number(parsed.maxOrders))) : Math.round(safeOrders * 1.15);
      const safeUnitQty = Number(parsed.predictedUnitQty) > 0 ? Math.round(Number(parsed.predictedUnitQty)) : baseline.predictedUnitQty;
      const safePhysical = Number(parsed.predictedPhysicalUnits) >= safeUnitQty ? Math.round(Number(parsed.predictedPhysicalUnits)) : Math.max(safeUnitQty, baseline.predictedPhysicalUnits);
      const safeRevenue = Number(parsed.predictedRevenue) > 0 ? Number(Number(parsed.predictedRevenue).toFixed(2)) : baseline.predictedRevenue;
      const safeGrowth = Number.isFinite(Number(parsed.growthTrendPct)) ? Number(Number(parsed.growthTrendPct).toFixed(1)) : baseline.growthTrendPct;

      const adjByRank = new Map();
      if (Array.isArray(parsed.productAdjustments)) {
        for (const adj of parsed.productAdjustments) {
          if (adj && adj.rank) adjByRank.set(Number(adj.rank), adj);
        }
      }

      const mergedProducts = fallbackForecast.productForecasts.map((pf, idx) => {
        const adj = adjByRank.get(idx + 1);
        if (!adj) return pf;
        const pOrders = Number(adj.predictedOrders) > 0 ? Math.round(Number(adj.predictedOrders)) : pf.predictedOrders;
        const pUnits = Number(adj.predictedUnitQty) > 0 ? Math.round(Number(adj.predictedUnitQty)) : pf.predictedUnitQty;
        const ratio = pf.predictedUnitQty > 0 ? pf.predictedPhysicalUnits / pf.predictedUnitQty : 1;
        const pPhys = Math.max(pUnits, Math.round(pUnits * ratio));
        return {
          ...pf,
          predictedOrders: pOrders,
          predictedUnitQty: pUnits,
          predictedPhysicalUnits: pPhys,
          recommendedStock: Math.ceil(pPhys * 1.15),
          trend: ['rising', 'steady', 'cooling'].includes(adj.trend) ? adj.trend : pf.trend,
          aiNote: typeof adj.note === 'string' ? adj.note.slice(0, 90) : ''
        };
      });

      return {
        predictedOrders: safeOrders,
        minOrders: safeMin,
        maxOrders: safeMax,
        predictedUnitQty: safeUnitQty,
        predictedPhysicalUnits: safePhysical,
        predictedRevenue: safeRevenue,
        growthTrendPct: safeGrowth,
        confidence: ['High', 'Medium', 'Low'].includes(parsed.confidence) ? parsed.confidence : baseline.confidence,
        executiveSummary: typeof parsed.executiveSummary === 'string' && parsed.executiveSummary.trim()
          ? parsed.executiveSummary.trim()
          : fallbackForecast.executiveSummary,
        keyInsights: Array.isArray(parsed.keyInsights) && parsed.keyInsights.length > 0
          ? parsed.keyInsights.slice(0, 5).map(s => String(s).trim()).filter(Boolean)
          : fallbackForecast.keyInsights,
        productForecasts: mergedProducts,
        aiGenerated: true,
        model: targetModel
      };
    } catch (err) {
      console.warn(`[Gemini Sales Forecast] Model ${targetModel} exception:`, err.message);
    }
  }

  return fallbackForecast;
};

/**
 * Generate EU Supplement & Marketplace Compliance Suggestions for a rejected,
 * suspended, inactive, or under-review product listing.
 * Reuses the user's configured Gemini API key (with smart EU EFSA rule-based fallback).
 */
const generateComplianceSuggestions = async ({
  title,
  description = '',
  country = 'DE',
  marketplace = 'Temu',
  sku = '',
  productId = '',
  status = 'rejected',
  rejectionReason = '',
  complianceIssues = [],
  variations = [],
  apiKey,
  model = DEFAULT_MODEL
}) => {
  const countryUpper = String(country || 'DE').toUpperCase();
  const issueTexts = (Array.isArray(complianceIssues) ? complianceIssues : [])
    .filter(i => i && i.status !== 'resolved')
    .map(i => `[${i.category || 'Compliance'}] ${i.reason || ''}`)
    .filter(Boolean);
  const combinedReason = [rejectionReason, ...issueTexts].filter(Boolean).join('; ') || `Listing status is "${status}" on ${marketplace} (${countryUpper})`;

  // Clean, deterministic EU supplement compliance fallback (works even if Gemini key/quota unavailable)
  const sanitizedTitle = String(title || 'Botanical Supplement')
    .replace(/\b(cure|cures|heal|heals|treat|treats|prevent|prevents|anti[- ]?cancer|miracle|guaranteed|100% effective|pharma|medical|medicine|pain relief|weight loss|fat burner|detox)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const fallback = {
    summary: `Review & update listing metadata for ${countryUpper} (${marketplace}) to comply with EU Food Supplement Directive 2002/46/EC, EFSA Health Claims Regulation (EC) No 1924/2006, and GPSR labeling rules.`,
    rootCause: combinedReason,
    suggestedTitle: sanitizedTitle ? `${sanitizedTitle} – Food Supplement` : 'Botanical Food Supplement',
    suggestedBullets: [
      'Dietary supplement formulated with carefully selected ingredients; not a substitute for a varied, balanced diet and healthy lifestyle.',
      'Clear daily serving instructions and ingredient breakdown with % NRV (Nutrient Reference Values) per EU Regulation (EU) No 1169/2011.',
      'Keep out of reach of young children; do not exceed the recommended daily intake.',
      'Manufactured under strict quality controls with full EU Responsible Person (GPSR) contact details and batch/best-before traceability.'
    ],
    checklist: [
      `Remove any prohibited disease, cure, treatment, or unauthorized EFSA health claims from title, bullets, and product images for ${countryUpper}.`,
      `Ensure mandatory food supplement labeling is provided in the local language of ${countryUpper} (product designation "Food Supplement", daily dosage, allergens, % NRV, warnings).`,
      'Upload EU GPSR Responsible Person details (company name, EU postal address, contact email) and valid EAN/GTIN + batch Certificate of Analysis (COA).',
      'Verify stock quantity > 0, active pricing, and approved category/pack variation attributes if listing became Inactive.',
      'Resubmit listing in Seller Center and log the applied correction in Issue History.'
    ],
    regulatoryNotes: `EU Food Supplements (Directive 2002/46/EC), Nutrition & Health Claims (Regulation EC 1924/2006), FIC Labeling (Regulation EU 1169/2011), and EU GPSR (Regulation EU 2023/988) apply across all 27 EU marketplaces including ${countryUpper}.`,
    generatedAt: new Date(),
    model: 'rule-based-eu-compliance',
    aiGenerated: false
  };

  const key = getActiveApiKey(apiKey);
  if (!key) {
    return fallback;
  }

  const varSummary = (Array.isArray(variations) ? variations : [])
    .slice(0, 6)
    .map(v => `${v.variationName || 'Standard'} (SKU: ${v.skuCode || v.skuId || '-'}, Stock: ${v.stock ?? 0})`)
    .join(', ');

  const prompt = `You are a senior European Union e-commerce & dietary supplement compliance specialist (EFSA Regulation EC 1924/2006, Food Supplement Directive 2002/46/EC, EU FIC 1169/2011, EU GPSR 2023/988, and Temu EU Marketplace Policies).

Analyze this flagged product listing and provide concrete, compliant corrections so it can be re-approved on ${marketplace} (${countryUpper}).

LISTING DETAILS:
- Marketplace: ${marketplace}
- Target EU Country: ${countryUpper}
- Product ID: ${productId || 'N/A'}
- SKU: ${sku || 'N/A'}
- Current Status: ${status}
- Current Title: "${title || ''}"
- Description: "${String(description || '').slice(0, 600)}"
- Variations: ${varSummary || 'Standard'}
- Violation / Rejection / Inactivation Reason: "${combinedReason}"

Return ONLY a valid JSON object (no markdown fences, no commentary) with this exact schema:
{
  "summary": "2-sentence executive summary of what went wrong and how to fix it",
  "rootCause": "Concise diagnosis of the compliance or listing policy trigger",
  "suggestedTitle": "Rewritten compliant product title (no disease/medical claims, clear supplement naming)",
  "suggestedBullets": ["4 concise compliant bullet points safe for EU marketplaces"],
  "checklist": ["4 to 6 concrete step-by-step actions to resolve and re-activate the listing"],
  "regulatoryNotes": "Specific EU/local regulation reference relevant to this product and ${countryUpper}"
}`;

  const candidateModels = [model, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash'];
  const uniqueModels = [...new Set(candidateModels.filter(Boolean))];

  for (const targetModel of uniqueModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${key}`;
    try {
      const res = await httpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 900
          }
        }),
        timeout: 16000
      });

      if (!res.ok) continue;
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
      if (!rawText) continue;

      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (!jsonMatch) continue;

      const parsed = JSON.parse(jsonMatch[0]);
      return {
        summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : fallback.summary,
        rootCause: typeof parsed.rootCause === 'string' && parsed.rootCause.trim() ? parsed.rootCause.trim() : fallback.rootCause,
        suggestedTitle: typeof parsed.suggestedTitle === 'string' && parsed.suggestedTitle.trim() ? parsed.suggestedTitle.trim() : fallback.suggestedTitle,
        suggestedBullets: Array.isArray(parsed.suggestedBullets) && parsed.suggestedBullets.length > 0
          ? parsed.suggestedBullets.slice(0, 6).map(s => String(s).trim()).filter(Boolean)
          : fallback.suggestedBullets,
        checklist: Array.isArray(parsed.checklist) && parsed.checklist.length > 0
          ? parsed.checklist.slice(0, 8).map(s => String(s).trim()).filter(Boolean)
          : fallback.checklist,
        regulatoryNotes: typeof parsed.regulatoryNotes === 'string' && parsed.regulatoryNotes.trim() ? parsed.regulatoryNotes.trim() : fallback.regulatoryNotes,
        generatedAt: new Date(),
        model: targetModel,
        aiGenerated: true
      };
    } catch (err) {
      console.warn(`[Gemini Compliance] Model ${targetModel} error:`, err.message);
    }
  }

  return fallback;
};

module.exports = {
  testGeminiConnection,
  generateHumanReturnReply,
  generateHumanTicketReply,
  generateHumanFulfillmentAppeal,
  generateRandomHumanFulfillmentAppeal,
  generateSalesForecast,
  generateComplianceSuggestions,
  DEFAULT_MODEL
};
