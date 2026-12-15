export const contracts = `chat.list|im +chat-list||page-token||bot
chat.history|im +chat-messages-list|chat-id|start end page-token|--no-reactions|bot
chat.search|im +messages-search|chat-id|query start end page-token||bot
chat.members|im +chat-members-list|chat-id|page-token||bot
chat.send|im +messages-send|chat-id|text||bot
chat.dm|im +messages-send|user-id|text||bot
chat.message|im +messages-mget|message-ids||--no-reactions|bot
chat.reply|im +messages-reply|message-id|text||bot
chat.recall|im messages delete|message-id||--yes|bot
attendance.read|api GET|path params|||bot
approval.read|api GET|path params|||bot
recruitment.read|api GET|path params|||bot
attendance.timesheets|api POST /open-apis/attendance/v1/user_tasks/query|params data|||bot
attendance.adjustments|api POST /open-apis/attendance/v1/user_task_remedys/query|params data|||bot
attendance.shifts|api POST /open-apis/attendance/v1/user_daily_shifts/query|params data|||bot
approval.search|approval approvals search|data|||user
recruitment.tests|api POST /open-apis/hire/v1/tests/search|params data|||bot
attendance.flows|api POST /open-apis/attendance/v1/user_flows/query|params data|||bot
attendance.groups|api GET /open-apis/attendance/v1/groups|params|||bot
approval.instances|api POST /open-apis/approval/v4/instances/query|params data|||bot
approval.tasks|api GET /open-apis/approval/v4/tasks/query|params|||bot
recruitment.jobs|api GET /open-apis/hire/v1/jobs|params|||bot
recruitment.requirements|api GET /open-apis/hire/v1/job_requirements|params|||bot
chat.thread|im +threads-messages-list|thread|page-token||bot
chat.resolve|im +chat-search||query||bot
chat.react|im reactions create|message-id data|||bot
chat.unreact|im reactions delete|message-id reaction-id|||bot
doc.create|docs +create|parent-token|title content|--doc-format markdown|bot
drive.members|drive +member-list|token type|||bot
drive.grant|drive +member-add|token type member-id member-type perm||--yes|bot
drive.revoke|drive +member-remove|token type member-id member-type||--yes|bot
wiki.node|wiki +node-get|node-token|||bot
doc.read|docs +fetch|doc|keyword|--scope keyword|bot
doc.append|docs +update|doc|content|--command append --doc-format markdown|bot
doc.replace|docs +update|doc|pattern content|--command str_replace --doc-format markdown|bot
sheet.tabs|sheets +workbook-info|spreadsheet-token|||bot
sheet.read|sheets +cells-get|spreadsheet-token sheet-id|range||bot
sheet.write|sheets +cells-set|spreadsheet-token sheet-id range|cells||bot
base.tables|base +table-list|base-token||--format json|bot
base.fields|base +field-list|base-token table-id||--format json|bot
base.records|base +record-list|base-token table-id|offset limit|--format json|bot
base.record|base +record-get|base-token table-id|record-id|--format json|bot
base.create|base +record-upsert|base-token table-id|json|--format json|bot
base.update|base +record-upsert|base-token table-id record-id|json|--format json|bot
contact.find|contact +search-user||query||user
meeting.detail|vc +detail|meeting-ids|||bot
minutes.summary|minutes +detail|minute-tokens||--summary --todo|bot
task.create|task +create|tasklist-id|summary description due||bot
task.create-assigned|task +create|tasklist-id assignee|summary description due||bot
task.update|task +update|task-id|summary description due||bot
task.remind|task +reminder|task-id|set||bot
mail.search|mail +triage||query page-token||user
mail.message|mail +message||message-id||user
mail.thread|mail +thread||thread-id||user
mail.draft|mail +draft-create|to|subject body||user
mail.send|mail +send|to|subject body|--confirm-send|user`
  .split('\n')
  .map((row) => row.split('|'))

const values: Record<string, string> = {
  'page-token': 'next_page',
  'chat-id': 'oc_room',
  'user-id': 'ou_operator',
  text: 'First line\nsecond line',
  'message-id': 'om_source',
  'message-ids': 'om_source',
  'reaction-id': 'reaction_fixture',
  thread: 'omt_fixture',
  start: '2030-01-01T00:00:00Z',
  end: '2030-01-02T00:00:00Z',
  query: 'fixture',
  'parent-token': 'fldFixture',
  title: 'Notes',
  content: 'Meeting notes',
  token: 'DocFixture',
  type: 'docx',
  'member-id': 'ou_operator',
  'member-type': 'openid',
  perm: 'view',
  'node-token': 'WikiFixture',
  doc: 'DocFixture',
  keyword: 'notes',
  pattern: 'original',
  'spreadsheet-token': 'SheetFixture',
  'sheet-id': 'sheet1',
  range: 'A1',
  cells: '[[{"value":"fixture"}]]',
  'base-token': 'BaseFixture',
  'table-id': 'tblFixture',
  offset: '0',
  limit: '10',
  'record-id': 'recFixture',
  json: '{"Title":"Fixture"}',
  'meeting-ids': '12345678901',
  'minute-tokens': 'obcfixture',
  'tasklist-id': '12345678-1111-4222-8333-123456789abc',
  assignee: 'ou_operator',
  summary: 'Review notes',
  description: 'Fixture',
  due: '2030-01-02T09:00:00Z',
  'task-id': '12345678-1111-4222-8333-123456789abd',
  set: '15m',
  'thread-id': 'mail_thread',
  to: 'reader@example.invalid',
  subject: 'Fixture',
  body: 'Hello',
  params: '{"page_size":10}',
  data: '{}'
}
const custom: Record<string, Record<string, string>> = {
  'attendance.read': { path: '/open-apis/attendance/v1/groups', params: '{"page_size":10}' },
  'approval.read': { path: '/open-apis/approval/v4/instances/fixture', params: '{}' },
  'recruitment.read': { path: '/open-apis/hire/v1/jobs', params: '{"page_size":10}' },
  'approval.tasks': { params: '{"user_id":"ou_operator","user_id_type":"open_id","topic":"1"}' },
  'approval.instances': { data: '{"approval_code":"fixture"}' },
  'approval.search': { data: '{"keyword":"Fixture","page_size":10}' },
  'recruitment.tests': { data: '{"application_id_list":["123"]}' },
  'chat.react': { data: '{"reaction_type":{"emoji_type":"OK"}}' },
  'mail.message': { 'message-id': 'mail_fixture' }
}
for (const n of ['timesheets', 'shifts', 'adjustments', 'flows']) {
  custom[`attendance.${n}`] = {
    params: '{"employee_type":"employee_id"}',
    data: JSON.stringify({
      user_ids: ['fixture_employee'],
      ...(['timesheets', 'shifts'].includes(n)
        ? { check_date_from: 20300101, check_date_to: 20300102 }
        : { check_time_from: '1893456000', check_time_to: '1893542400' })
    })
  }
}
export function fields(keys: string, operation: string) {
  return Object.fromEntries(
    keys
      .split(' ')
      .filter(Boolean)
      .map((k) => [k, custom[operation]?.[k] ?? values[k]!])
  )
}
