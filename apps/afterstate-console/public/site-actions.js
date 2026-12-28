import { App } from "./script.js";

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_console_state",
      description: "Read AFTERSTATE console state: product name, screens, the visitor's current trip and its operation statuses, the demo Goa trip, and each provider origin and network URL. Call it before answering about providers. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    });
  }
}

export const registerActions = SiteActions.registerActions;
