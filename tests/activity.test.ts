import { describe, expect, it } from "vitest";
import { activityFor, firstSentence } from "../src/main/agent/activity";

describe("activity labels", () => {
  it.each([
    ["azure_devops__wit_my_work_items", "Fetching your work items in Azure DevOps", "Checking Azure DevOps."],
    ["azure_devops__search_workitem", "Searching work item in Azure DevOps", "Searching Azure DevOps."],
    ["jira__jira_search", "Searching Jira", "Searching Jira."],
    ["jira__jira_get_issue", "Fetching issue in Jira", "Checking Jira."],
    ["outlook_unread", "Checking unread mail in Outlook", "Checking Outlook."],
    ["claude_code_start", "Starting Claude Code", "Starting Claude Code."],
    ["copilot_assign", "Assigning Copilot", "Assigning Copilot."],
    ["add_finance_entry", "Adding finance entry", "Adding finance entry."],
    ["calendar_create_event", "Creating event in Google Calendar", "Creating event in Google Calendar."],
    ["calendar_list_events", "Listing events in Google Calendar", "Checking Google Calendar."],
    ["contacts_find_address", "Finding address in Google Contacts", "Checking Google Contacts."],
    ["computer_task", "Checking the screen", "Checking the screen."],
  ])("%s", (name, panel, spoken) => expect(activityFor(name)).toEqual({ panel, spoken }));

  it("first sentence of a progress note", () => {
    expect(firstSentence("Looking up your sprint board. Then I'll filter.")).toBe("Looking up your sprint board.");
    expect(firstSentence("Looking up your sprint")).toBeNull();
  });
});
