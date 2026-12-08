/**
 * URL shapes the redactor must template, checked by `selfcheck.mjs` directly against the shared
 * redaction module: these need real Microsoft 365 hosts, which a local server cannot be.
 */
const G1 = '11111111-2222-3333-4444-555555555555';
const G2 = '66666666-7777-8888-9999-000000000000';
export const TENANT_SHAPES = [
  [
    'https://graph.microsoft.com',
    '/v1.0/users/jane@contoso.com/drive/root:/Finance/Q1%20budget.xlsx:/content',
    'graph.microsoft.com/v1.0/users/{upn}/drive/root:/{path}:/content',
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/sites/contoso.sharepoint.com:/sites/finance-team',
    'graph.microsoft.com/v1.0/sites/{host}:/{path}',
  ],
  [
    'https://graph.microsoft.com',
    `/v1.0/sites/contoso.sharepoint.com,${G1},${G2}/drives`,
    'graph.microsoft.com/v1.0/sites/{site}/drives',
  ],
  [
    'https://contoso-my.sharepoint.com',
    `/personal/jane_contoso_com/_api/v2.0/drives/b!AbC123/items/01ABCDEF/uploadSession?guid='${G1}'&tempauth=xyz`,
    "{tenant}-my.sharepoint.com/personal/{upn}/_api/v2.0/drives/{id}/items/{id}/uploadSession?guid='{value}'&tempauth=<3b>",
  ],
  [
    'https://contoso.sharepoint.com',
    '/sites/finance-team/Shared%20Documents/Q1%20budget.xlsx',
    '{tenant}.sharepoint.com/sites/{site}/{path}/{path}',
  ],
  [
    'https://graph.microsoft.com',
    `/v1.0/users?$filter=startswith(displayName,'finance')&$search="budget"`,
    "graph.microsoft.com/v1.0/users?$filter=startswith(displayName,'{value}')&$search={value}",
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/users/jane/mailFolders/inbox/messages/AAMk1/attachments',
    'graph.microsoft.com/v1.0/users/{id}/mailFolders/inbox/messages/{id}/attachments',
  ],
  [
    'https://login.microsoftonline.com',
    '/contoso.onmicrosoft.com/oauth2/v2.0/token',
    'login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
  ],
  [
    'https://login.microsoftonline.com',
    '/common/discovery/instance',
    'login.microsoftonline.com/common/discovery/instance',
  ],
  [
    'https://outlook.office.com',
    "/api/v2.0/Users('jane@contoso.com')/Messages('AAMk')/AttachmentSessions('x')?authtoken=abcd",
    "outlook.office.com/api/v2.0/Users('{value}')/Messages('{value}')/AttachmentSessions('{value}')?authtoken=<4b>",
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/users/x/messages?$filter=from/emailAddress/address eq jane@contoso.com',
    'graph.microsoft.com/v1.0/users/{id}/messages?$filter=from/emailAddress/address eq {upn}',
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/users/jane@contoso.com/messages/AAMk1',
    'graph.microsoft.com/v1.0/users/{upn}/messages/{id}',
  ],
];

/** Teams thread ids contain an `@` but are not UPNs; Atlas sends them percent-encoded. */
export const TEAMS_THREAD_SHAPES = [
  [
    `/v1.0/teams/${G1}/channels/19%3Aabc123%40thread.tacv2/messages/1700000000000/hostedContents/aWQ9eF8wLHR5cGU9MSx1cmw9aHR0cHM6Ly9leGFtcGxl/$value`,
    'graph.microsoft.com/v1.0/teams/{guid}/channels/{channel}/messages/{n}/hostedContents/{id}/$value',
  ],
  [
    `/v1.0/teams/${G1}/channels/19:abc123@thread.skype/messages/delta`,
    'graph.microsoft.com/v1.0/teams/{guid}/channels/{channel}/messages/delta',
  ],
  [
    `/v1.0/chats/19:${G1}_${G2}@unq.gbl.spaces/messages`,
    'graph.microsoft.com/v1.0/chats/{thread}/messages',
  ],
  [
    '/v1.0/chats/19:meeting_abc123@thread.v2/members',
    'graph.microsoft.com/v1.0/chats/{thread}/members',
  ],
];
