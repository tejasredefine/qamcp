"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// src/index.ts
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const playwright_1 = require("playwright");
const node_fetch_1 = __importDefault(require("node-fetch"));
const form_data_1 = __importDefault(require("form-data"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
// --- Configuration ---
const WRIKE_TOKEN = process.env.WRIKE_API_TOKEN;
const WRIKE_FOLDER_ID = process.env.WRIKE_FOLDER_ID;
const PROJECT_ROOT = path_1.default.join(__dirname, "..");
const VIDEO_DIR = path_1.default.join(PROJECT_ROOT, "test_videos");
const REPORT_DIR = path_1.default.join(PROJECT_ROOT, "test_reports");
if (!fs_1.default.existsSync(VIDEO_DIR))
    fs_1.default.mkdirSync(VIDEO_DIR, { recursive: true });
if (!fs_1.default.existsSync(REPORT_DIR))
    fs_1.default.mkdirSync(REPORT_DIR, { recursive: true });
// --- State Management ---
let browser = null;
let context = null;
let page = null;
let envConfig = {
    browserType: "chromium",
    deviceName: null,
    viewport: { width: 2560, height: 1440 },
    isMobile: false,
};
let currentTestCase = null;
const testHistory = [];
const consoleLogs = [];
const networkErrors = [];
async function ensureBrowser() {
    if (!browser) {
        let launcher = playwright_1.chromium;
        let launchOptions = { headless: false };
        if (envConfig.browserType === "firefox")
            launcher = playwright_1.firefox;
        else if (envConfig.browserType === "webkit")
            launcher = playwright_1.webkit;
        else if (envConfig.browserType === "edge") {
            launcher = playwright_1.chromium;
            launchOptions.channel = "msedge"; // Launches actual installed Edge
        }
        const launchedBrowser = await launcher.launch(launchOptions);
        browser = launchedBrowser;
        let contextOptions = {
            recordVideo: { dir: VIDEO_DIR },
        };
        // Apply Device Emulation if specified
        if (envConfig.deviceName && playwright_1.devices[envConfig.deviceName]) {
            const deviceDesc = playwright_1.devices[envConfig.deviceName];
            contextOptions = { ...deviceDesc, ...contextOptions };
            contextOptions.recordVideo.size = deviceDesc.viewport; // Match video size to device
        }
        else {
            contextOptions.viewport = envConfig.viewport;
            contextOptions.isMobile = envConfig.isMobile;
            contextOptions.recordVideo.size = envConfig.viewport;
        }
        const createdContext = await launchedBrowser.newContext(contextOptions);
        context = createdContext;
        const createdPage = await createdContext.newPage();
        page = createdPage;
        createdPage.on("console", (msg) => consoleLogs.push({ type: msg.type(), text: msg.text() }));
        createdPage.on("response", (res) => {
            if (res.status() >= 400)
                networkErrors.push({ url: res.url(), status: res.status() });
        });
    }
    return page;
}
async function closeBrowser() {
    if (browser) {
        await browser.close();
        browser = null;
        context = null;
        page = null;
    }
}
// --- Wrike API Helpers ---
async function createWrikeTask(title, description, priority) {
    if (!WRIKE_TOKEN || !WRIKE_FOLDER_ID)
        throw new Error("Wrike credentials missing.");
    const res = await (0, node_fetch_1.default)("https://www.wrike.com/api/v4/tasks", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${WRIKE_TOKEN}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            title,
            description,
            priority,
            parents: [WRIKE_FOLDER_ID],
        }),
    });
    if (!res.ok)
        throw new Error(`Wrike Failed: ${await res.text()}`);
    const data = await res.json();
    return data.data[0].id;
}
async function uploadWrikeAttachment(taskId, filePath, fileName) {
    if (!fs_1.default.existsSync(filePath))
        return;
    const fileBuffer = fs_1.default.readFileSync(filePath);
    const formData = new form_data_1.default();
    formData.append("file", fileBuffer, {
        filename: fileName,
    });
    const res = await (0, node_fetch_1.default)(`https://www.wrike.com/api/v4/tasks/${taskId}/attachments`, {
        method: "POST",
        headers: Object.assign({ Authorization: `Bearer ${WRIKE_TOKEN}` }, formData.getHeaders()),
        body: formData,
    });
    if (!res.ok)
        console.error(`Upload failed:`, await res.text());
}
// --- HTML Report Generator ---
function generateHtmlReport(testCase) {
    const stepsHtml = testCase.steps
        .map((s) => `
        <li><strong>${s.action}</strong>
        ${s.screenshotBase64 ? `<br/><img src="data:image/png;base64,${s.screenshotBase64}" style="max-width: 400px; margin-top: 10px; border: 1px solid #ddd;"/>` : ""}</li>
    `)
        .join("");
    const statusColor = testCase.status === "pass"
        ? "#28a745"
        : testCase.status === "fail"
            ? "#dc3545"
            : "#ffc107";
    return `
        <!DOCTYPE html><html><head><title>${testCase.name}</title>
        <style>body{font-family:Arial,sans-serif;margin:40px;} .status{padding:5px 10px;border-radius:4px;color:white;background:${statusColor};} .env{background:#f8f9fa;padding:10px;border-radius:4px;margin-bottom:20px;}</style>
        </head><body>
        <h1>Test: ${testCase.name} <span class="status">${testCase.status.toUpperCase()}</span></h1>
        <div class="env"><strong>Environment:</strong> ${testCase.environment}</div>
        ${testCase.errorMessage ? `<p style="color:red;"><strong>Error:</strong> ${testCase.errorMessage}</p>` : ""}
        <h2>Steps & Visuals</h2><ol>${stepsHtml}</ol>
        ${testCase.videoPath ? `<h2>Session Video</h2><video controls width="600"><source src="${path_1.default.resolve(testCase.videoPath)}" type="video/webm"></video>` : ""}
        </body></html>`;
}
function parseCsv(raw, delimiter = ",") {
    const rows = [];
    let currentRow = [];
    let currentValue = "";
    let inQuotes = false;
    for (let i = 0; i < raw.length; i++) {
        const char = raw[i];
        const nextChar = raw[i + 1];
        if (char === '"') {
            if (inQuotes && nextChar === '"') {
                currentValue += '"';
                i++;
            }
            else {
                inQuotes = !inQuotes;
            }
            continue;
        }
        if (!inQuotes && char === delimiter) {
            currentRow.push(currentValue.trim());
            currentValue = "";
            continue;
        }
        if (!inQuotes && (char === "\n" || char === "\r")) {
            if (char === "\r" && raw[i + 1] === "\n")
                i++;
            if (currentValue.length || currentRow.length) {
                currentRow.push(currentValue.trim());
                rows.push(currentRow);
            }
            currentRow = [];
            currentValue = "";
            continue;
        }
        currentValue += char;
    }
    if (currentValue.length || currentRow.length) {
        currentRow.push(currentValue.trim());
        rows.push(currentRow);
    }
    return rows.filter((row) => row.length > 0);
}
function csvRowsToObjects(rows) {
    const headers = rows[0] || [];
    return rows.slice(1).map((row) => {
        const obj = {};
        headers.forEach((header, index) => {
            obj[header.trim()] = row[index]?.trim() ?? "";
        });
        return obj;
    });
}
function normalizeCsvStep(row) {
    return {
        action: (row.action ||
            row.Action ||
            row.step ||
            row.Step ||
            "").toLowerCase(),
        selector: row.selector || row.Selector || "",
        value: row.value || row.Value || "",
        url: row.url || row.URL || "",
        timeout: row.timeout ? Number(row.timeout) : undefined,
        text: row.text || row.Text || "",
        description: row.description || row.Description || "",
        take_screenshot: row.take_screenshot === "true" ||
            row.take_screenshot === "1" ||
            row.take_screenshot === true,
    };
}
async function executeCsvStep(step) {
    const page = await ensureBrowser();
    switch (step.action) {
        case "navigate":
            await page.goto(step.url);
            break;
        case "click":
            await page.click(step.selector);
            break;
        case "type":
        case "fill":
            await page.fill(step.selector, step.value);
            break;
        case "hover":
            await page.hover(step.selector);
            break;
        case "dblclick":
            await page.dblclick(step.selector);
            break;
        case "select_option":
            await page.selectOption(step.selector, step.value);
            break;
        case "check":
            await page.check(step.selector);
            break;
        case "uncheck":
            await page.uncheck(step.selector);
            break;
        case "press":
            await page.press(step.selector, step.value);
            break;
        case "wait_for_selector":
            await page.waitForSelector(step.selector, {
                timeout: step.timeout,
            });
            break;
        case "wait_for_timeout":
            await page.waitForTimeout(step.timeout ?? 1000);
            break;
        case "set_content":
            await page.setContent(step.value);
            break;
        case "reload":
            await page.reload();
            break;
        case "screenshot": {
            const screenshot = await page.screenshot();
            return screenshot.toString("base64");
        }
        case "log_step":
            return step.description || step.value || step.selector || "Logged step";
        default:
            throw new Error(`Unsupported CSV action: ${step.action}`);
    }
    return step.description || `Executed ${step.action}`;
}
async function runCsvTestPlan(options) {
    let rawCsv = "";
    if (options.csvData) {
        rawCsv = options.csvData;
    }
    else if (options.csvPath) {
        const resolvedPath = path_1.default.isAbsolute(options.csvPath)
            ? options.csvPath
            : path_1.default.join(PROJECT_ROOT, options.csvPath);
        if (!fs_1.default.existsSync(resolvedPath))
            throw new Error(`CSV file not found: ${resolvedPath}`);
        rawCsv = fs_1.default.readFileSync(resolvedPath, "utf8");
    }
    else {
        throw new Error("Either csv_path or csv_data is required.");
    }
    const rows = parseCsv(rawCsv, options.delimiter ?? ",");
    if (!rows.length)
        throw new Error("CSV file contains no rows.");
    const steps = csvRowsToObjects(rows).map(normalizeCsvStep);
    await closeBrowser();
    await ensureBrowser();
    const envStr = `${envConfig.browserType.toUpperCase()} | ${envConfig.deviceName || `Custom Viewport (${envConfig.viewport.width}x${envConfig.viewport.height})`}`;
    currentTestCase = {
        id: Date.now().toString(),
        name: options.name,
        status: "run",
        environment: envStr,
        steps: [],
    };
    for (const step of steps) {
        const actionResult = await executeCsvStep(step);
        const testStep = {
            id: currentTestCase.steps.length + 1,
            action: step.action || "unknown",
        };
        if (step.take_screenshot) {
            const screenshotData = await (await ensureBrowser()).screenshot();
            testStep.screenshotBase64 = screenshotData.toString("base64");
        }
        if (actionResult && typeof actionResult === "string") {
            testStep.action += `: ${actionResult}`;
        }
        currentTestCase.steps.push(testStep);
    }
    currentTestCase.status = "pass";
    const reportPath = path_1.default.join(REPORT_DIR, `${currentTestCase.id}_report.html`);
    fs_1.default.writeFileSync(reportPath, generateHtmlReport(currentTestCase), "utf8");
    testHistory.push(currentTestCase);
    const executedTc = currentTestCase;
    currentTestCase = null;
    return { reportPath, testCase: executedTc };
}
// --- MCP Server Setup ---
const server = new index_js_1.Server({ name: "qa-cross-platform-mcp", version: "3.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => {
    return {
        tools: [
            {
                name: "setup_environment",
                description: "Configure the browser and device BEFORE starting a test. Examples: Desktop Chrome, Firefox, Edge, iPhone 16, Pixel 5, iPad Pro.",
                inputSchema: {
                    type: "object",
                    properties: {
                        browser: {
                            type: "string",
                            enum: ["chromium", "firefox", "webkit", "edge"],
                            description: "Browser engine. Use 'webkit' for iOS/Safari, 'edge' for MS Edge.",
                        },
                        device: {
                            type: "string",
                            description: "Device name from Playwright's device list (e.g., 'iPhone 16', 'Pixel 5', 'iPad Pro generator'). Leave empty for desktop.",
                        },
                        viewport_width: {
                            type: "number",
                            description: "Custom viewport width (ignored if device is set)",
                        },
                        viewport_height: {
                            type: "number",
                            description: "Custom viewport height (ignored if device is set)",
                        },
                        is_mobile: {
                            type: "boolean",
                            description: "Simulate mobile touch events (ignored if device is set)",
                        },
                    },
                    required: ["browser"],
                },
            },
            {
                name: "start_test_case",
                description: "Initialize a new test case tracking session",
                inputSchema: {
                    type: "object",
                    properties: { name: { type: "string" } },
                    required: ["name"],
                },
            },
            {
                name: "navigate",
                description: "Navigate to URL",
                inputSchema: {
                    type: "object",
                    properties: { url: { type: "string" } },
                    required: ["url"],
                },
            },
            {
                name: "click",
                description: "Click element",
                inputSchema: {
                    type: "object",
                    properties: { selector: { type: "string" } },
                    required: ["selector"],
                },
            },
            {
                name: "type",
                description: "Type text into an input",
                inputSchema: {
                    type: "object",
                    properties: {
                        selector: { type: "string" },
                        text: { type: "string" },
                        delay: { type: "number" },
                    },
                    required: ["selector", "text"],
                },
            },
            {
                name: "hover",
                description: "Hover over an element",
                inputSchema: {
                    type: "object",
                    properties: { selector: { type: "string" } },
                    required: ["selector"],
                },
            },
            {
                name: "dblclick",
                description: "Double-click an element",
                inputSchema: {
                    type: "object",
                    properties: { selector: { type: "string" } },
                    required: ["selector"],
                },
            },
            {
                name: "select_option",
                description: "Select a value in a dropdown",
                inputSchema: {
                    type: "object",
                    properties: {
                        selector: { type: "string" },
                        value: { type: ["string", "array"] },
                        label: { type: ["string", "array"] },
                        index: { type: ["number", "array"] },
                    },
                    required: ["selector"],
                },
            },
            {
                name: "check",
                description: "Check a checkbox or radio button",
                inputSchema: {
                    type: "object",
                    properties: { selector: { type: "string" } },
                    required: ["selector"],
                },
            },
            {
                name: "uncheck",
                description: "Uncheck a checkbox",
                inputSchema: {
                    type: "object",
                    properties: { selector: { type: "string" } },
                    required: ["selector"],
                },
            },
            {
                name: "press",
                description: "Press a keyboard key",
                inputSchema: {
                    type: "object",
                    properties: {
                        selector: { type: "string" },
                        key: { type: "string" },
                    },
                    required: ["selector", "key"],
                },
            },
            {
                name: "wait_for_selector",
                description: "Wait for an element matching selector",
                inputSchema: {
                    type: "object",
                    properties: {
                        selector: { type: "string" },
                        timeout: { type: "number" },
                    },
                    required: ["selector"],
                },
            },
            {
                name: "wait_for_timeout",
                description: "Wait for a fixed amount of time",
                inputSchema: {
                    type: "object",
                    properties: { timeout: { type: "number" } },
                    required: ["timeout"],
                },
            },
            {
                name: "title",
                description: "Get the current page title",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "current_url",
                description: "Get the current page URL",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "set_content",
                description: "Set HTML content on the current page",
                inputSchema: {
                    type: "object",
                    properties: { html: { type: "string" } },
                    required: ["html"],
                },
            },
            {
                name: "reload",
                description: "Reload the current page",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "evaluate",
                description: "Evaluate JavaScript in the page context",
                inputSchema: {
                    type: "object",
                    properties: {
                        expression: { type: "string" },
                        arg: {
                            type: ["string", "number", "boolean", "object", "array", "null"],
                        },
                    },
                    required: ["expression"],
                },
            },
            {
                name: "playwright_command",
                description: "Run a generic Playwright page method by name",
                inputSchema: {
                    type: "object",
                    properties: {
                        command: { type: "string" },
                        args: { type: "array" },
                    },
                    required: ["command"],
                },
            },
            {
                name: "new_page",
                description: "Open a new browser page",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "close_page",
                description: "Close the current browser page",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "pages",
                description: "List open pages with URLs",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "current_page_count",
                description: "Get the number of open pages",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "get_cookies",
                description: "Get cookies for the current browser context",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "set_cookie",
                description: "Set a cookie into the current browser context",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string" },
                        value: { type: "string" },
                        url: { type: "string" },
                        domain: { type: "string" },
                        path: { type: "string" },
                        expires: { type: "number" },
                        httpOnly: { type: "boolean" },
                        secure: { type: "boolean" },
                        sameSite: { type: "string", enum: ["Strict", "Lax", "None"] },
                    },
                    required: ["name", "value", "url"],
                },
            },
            {
                name: "clear_cookies",
                description: "Clear all cookies in the current browser context",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "run_csv_test_plan",
                description: "Execute a CSV-based test plan and generate a report",
                inputSchema: {
                    type: "object",
                    properties: {
                        name: { type: "string" },
                        csv_path: { type: "string" },
                        csv_data: { type: "string" },
                        delimiter: { type: "string" },
                    },
                    required: ["name"],
                },
            },
            {
                name: "screenshot",
                description: "Take screenshot",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "log_step",
                description: "Log a manual step and optionally take a screenshot",
                inputSchema: {
                    type: "object",
                    properties: {
                        action: { type: "string" },
                        take_screenshot: { type: "boolean" },
                    },
                    required: ["action"],
                },
            },
            {
                name: "finish_test_case",
                description: "Mark test case as pass or fail",
                inputSchema: {
                    type: "object",
                    properties: {
                        status: { type: "string", enum: ["pass", "fail"] },
                        error_message: { type: "string" },
                    },
                    required: ["status"],
                },
            },
            {
                name: "generate_report",
                description: "Generate an HTML report for the current test case",
                inputSchema: { type: "object", properties: {} },
            },
            {
                name: "create_wrike_ticket",
                description: "Create a Wrike bug ticket with video, screenshots, and steps",
                inputSchema: {
                    type: "object",
                    properties: {
                        priority: {
                            type: "string",
                            enum: ["Low", "Normal", "High", "Critical"],
                        },
                        issue_type: { type: "string" },
                    },
                    required: ["priority", "issue_type"],
                },
            },
            {
                name: "reset_browser",
                description: "Close the current browser and reset the environment",
                inputSchema: { type: "object", properties: {} },
            },
        ],
    };
});
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
        switch (name) {
            case "setup_environment":
                await closeBrowser(); // Close existing if re-configuring
                envConfig.browserType = args.browser;
                envConfig.deviceName = args.device || null;
                if (args.viewport_width && args.viewport_height) {
                    envConfig.viewport = {
                        width: args.viewport_width,
                        height: args.viewport_height,
                    };
                }
                envConfig.isMobile = args.is_mobile || false;
                return {
                    content: [
                        {
                            type: "text",
                            text: `Environment set: ${envConfig.browserType} ${envConfig.deviceName || "Desktop"}`,
                        },
                    ],
                };
            case "reset_browser":
                await closeBrowser();
                return {
                    content: [{ type: "text", text: "Browser closed and reset." }],
                };
            case "start_test_case":
                const p = await ensureBrowser();
                const envStr = `${envConfig.browserType.toUpperCase()} | ${envConfig.deviceName || `Custom Viewport (${envConfig.viewport.width}x${envConfig.viewport.height})`}`;
                currentTestCase = {
                    id: Date.now().toString(),
                    name: args.name,
                    status: "run",
                    environment: envStr,
                    steps: [],
                };
                return {
                    content: [
                        {
                            type: "text",
                            text: `Started test case: ${currentTestCase.name} on ${envStr}`,
                        },
                    ],
                };
            case "navigate":
                await (await ensureBrowser()).goto(args.url);
                return { content: [{ type: "text", text: `Navigated` }] };
            case "click":
                await (await ensureBrowser()).click(args.selector);
                return { content: [{ type: "text", text: `Clicked` }] };
            case "type":
                await (await ensureBrowser()).type(args.selector, args.text, args.delay ? { delay: args.delay } : undefined);
                return { content: [{ type: "text", text: `Typed` }] };
            case "hover":
                await (await ensureBrowser()).hover(args.selector);
                return { content: [{ type: "text", text: `Hovered` }] };
            case "dblclick":
                await (await ensureBrowser()).dblclick(args.selector);
                return { content: [{ type: "text", text: `Double-clicked` }] };
            case "select_option":
                await (await ensureBrowser()).selectOption(args.selector, {
                    value: args.value,
                    label: args.label,
                    index: args.index,
                });
                return { content: [{ type: "text", text: `Option selected` }] };
            case "check":
                await (await ensureBrowser()).check(args.selector);
                return { content: [{ type: "text", text: `Checked` }] };
            case "uncheck":
                await (await ensureBrowser()).uncheck(args.selector);
                return { content: [{ type: "text", text: `Unchecked` }] };
            case "press":
                await (await ensureBrowser()).press(args.selector, args.key);
                return { content: [{ type: "text", text: `Pressed ${args.key}` }] };
            case "wait_for_selector":
                await (await ensureBrowser()).waitForSelector(args.selector, {
                    timeout: args.timeout,
                });
                return { content: [{ type: "text", text: `Selector ready` }] };
            case "wait_for_timeout":
                await (await ensureBrowser()).waitForTimeout(args.timeout);
                return {
                    content: [{ type: "text", text: `Waited ${args.timeout}ms` }],
                };
            case "title": {
                const title = await (await ensureBrowser()).title();
                return { content: [{ type: "text", text: title }] };
            }
            case "current_url": {
                const url = (await ensureBrowser()).url();
                return { content: [{ type: "text", text: url }] };
            }
            case "set_content":
                await (await ensureBrowser()).setContent(args.html);
                return { content: [{ type: "text", text: `Content set` }] };
            case "reload":
                await (await ensureBrowser()).reload();
                return { content: [{ type: "text", text: `Reloaded` }] };
            case "evaluate": {
                const result = await (await ensureBrowser()).evaluate(args.expression, args.arg);
                return {
                    content: [
                        { type: "text", text: `Result: ${JSON.stringify(result)}` },
                    ],
                };
            }
            case "playwright_command": {
                const page = await ensureBrowser();
                const commandName = args.command;
                const pageFn = page[commandName];
                if (typeof pageFn !== "function")
                    throw new Error(`Playwright method not found: ${commandName}`);
                const result = await pageFn.apply(page, args.args || []);
                return {
                    content: [
                        {
                            type: "text",
                            text: `Playwright command result: ${JSON.stringify(result)}`,
                        },
                    ],
                };
            }
            case "new_page": {
                const currentPage = await ensureBrowser();
                const newPage = await currentPage.context().newPage();
                page = newPage;
                newPage.on("console", (msg) => consoleLogs.push({ type: msg.type(), text: msg.text() }));
                newPage.on("response", (res) => {
                    if (res.status() >= 400)
                        networkErrors.push({ url: res.url(), status: res.status() });
                });
                return { content: [{ type: "text", text: `Opened new page` }] };
            }
            case "close_page": {
                if (!page)
                    throw new Error("No active page to close.");
                await page.close();
                const pages = page.context().pages();
                page = pages.length ? pages[0] : null;
                return {
                    content: [
                        {
                            type: "text",
                            text: `Closed page, active pages: ${page ? pages.length : 0}`,
                        },
                    ],
                };
            }
            case "pages": {
                const currentPage = await ensureBrowser();
                const pages = currentPage.context().pages();
                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify(pages.map((p) => ({
                                url: p.url(),
                                title: p.title ? p.title() : undefined,
                            }))),
                        },
                    ],
                };
            }
            case "current_page_count": {
                const currentPage = await ensureBrowser();
                return {
                    content: [
                        { type: "text", text: `${currentPage.context().pages().length}` },
                    ],
                };
            }
            case "get_cookies": {
                const currentPage = await ensureBrowser();
                const cookies = await currentPage.context().cookies();
                return {
                    content: [{ type: "text", text: JSON.stringify(cookies) }],
                };
            }
            case "set_cookie": {
                const currentPage = await ensureBrowser();
                await currentPage.context().addCookies([
                    {
                        name: args.name,
                        value: args.value,
                        url: args.url,
                        domain: args.domain,
                        path: args.path,
                        expires: args.expires,
                        httpOnly: args.httpOnly,
                        secure: args.secure,
                        sameSite: args.sameSite,
                    },
                ]);
                return { content: [{ type: "text", text: `Cookie set` }] };
            }
            case "clear_cookies": {
                const currentPage = await ensureBrowser();
                await currentPage.context().clearCookies();
                return { content: [{ type: "text", text: `Cookies cleared` }] };
            }
            case "run_csv_test_plan": {
                const result = await runCsvTestPlan({
                    name: args.name,
                    csvPath: args.csv_path,
                    csvData: args.csv_data,
                    delimiter: args.delimiter,
                });
                return {
                    content: [
                        {
                            type: "text",
                            text: `CSV test plan executed. Report: ${result.reportPath}`,
                        },
                    ],
                };
            }
            case "screenshot":
                const buf = await (await ensureBrowser()).screenshot();
                return {
                    content: [
                        {
                            type: "image",
                            data: buf.toString("base64"),
                            mimeType: "image/png",
                        },
                    ],
                };
            case "log_step":
                if (!currentTestCase)
                    throw new Error("No active test case.");
                const step = {
                    id: currentTestCase.steps.length + 1,
                    action: args.action,
                };
                if (args.take_screenshot) {
                    const imgBuf = await (await ensureBrowser()).screenshot();
                    step.screenshotBase64 = imgBuf.toString("base64");
                }
                currentTestCase.steps.push(step);
                return { content: [{ type: "text", text: `Logged step ${step.id}` }] };
            case "finish_test_case":
                if (!currentTestCase)
                    throw new Error("No active test case.");
                currentTestCase.status = args.status;
                currentTestCase.errorMessage = args.error_message;
                const activeVideo = page?.video();
                if (activeVideo) {
                    const videoPath = path_1.default.join(VIDEO_DIR, `${currentTestCase.id}.webm`);
                    await activeVideo.saveAs(videoPath);
                    currentTestCase.videoPath = videoPath;
                }
                testHistory.push(currentTestCase);
                const tc = currentTestCase;
                currentTestCase = null;
                return {
                    content: [
                        {
                            type: "text",
                            text: `Test case "${tc.name}" finished: ${tc.status}`,
                        },
                    ],
                };
            case "generate_report":
                if (!testHistory.length)
                    throw new Error("No finished test cases.");
                const tcForReport = testHistory[testHistory.length - 1];
                const html = generateHtmlReport(tcForReport);
                const reportPath = path_1.default.join(REPORT_DIR, `${tcForReport.id}_report.html`);
                fs_1.default.writeFileSync(reportPath, html);
                return {
                    content: [{ type: "text", text: `Report generated: ${reportPath}` }],
                };
            case "create_wrike_ticket":
                if (!testHistory.length)
                    throw new Error("No finished test cases.");
                const failedTc = testHistory.find((t) => t.status === "fail") ||
                    testHistory[testHistory.length - 1];
                const stepsText = failedTc.steps
                    .map((s) => `<li>${s.action}</li>`)
                    .join("");
                const currentUrl = page?.url() ?? "unknown";
                const description = `
                    <h3>Environment: ${failedTc.environment}</h3>
                    <h3>Issue Type: ${args.issue_type}</h3>
                    <h3>Steps to Recreate:</h3><ol>${stepsText}</ol>
                    <h3>Diagnostics:</h3>
                    <p>URL: ${currentUrl}</p>
                    <p>Console Errors: ${consoleLogs.filter((l) => l.type === "error").length}</p>
                `;
                const taskId = await createWrikeTask(`[BUG][${failedTc.environment}] ${failedTc.name}`, description, args.priority);
                if (failedTc.videoPath)
                    await uploadWrikeAttachment(taskId, failedTc.videoPath, "session_recording.webm");
                const lastScreenshot = [...failedTc.steps]
                    .reverse()
                    .find((s) => s.screenshotBase64);
                if (lastScreenshot) {
                    const imgPath = path_1.default.join(VIDEO_DIR, `${failedTc.id}_snapshot.png`);
                    fs_1.default.writeFileSync(imgPath, Buffer.from(lastScreenshot.screenshotBase64, "base64"));
                    await uploadWrikeAttachment(taskId, imgPath, "failure_snapshot.png");
                }
                return {
                    content: [
                        { type: "text", text: `Wrike ticket created! ID: ${taskId}` },
                    ],
                };
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
    }
    catch (error) {
        return {
            content: [{ type: "text", text: `Error: ${error.message}` }],
            isError: true,
        };
    }
});
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    console.error("Cross-Platform QA Playwright MCP Server running on stdio");
}
main().catch(console.error);
