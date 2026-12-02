// Names of the live "something changed" events sent to browsers (Socket.IO).
// An event never carries record data: the browser reacts by asking the REST API again, which
// applies the permission checks. The client keeps its own copy of these names
// (client/src/config/realtimeEvents.js), because the two projects share no code.

export const SOCKET_EVENTS = {
  // Sent to one user: their own account changed (name, picture, account type, …).
  meChanged: 'me.changed',
  // The list of users changed.
  usersChanged: 'users.changed',
  // An account type or its permissions changed: everyone's menu and rights may differ now.
  permissionsChanged: 'permissions.changed',
  // An account (customer company) was added, changed or deleted.
  accountsChanged: 'accounts.changed',
  // A contact (a person at a customer company) was added, changed or deleted.
  contactsChanged: 'contacts.changed',
  // A plant or one of its machines was added, changed or deleted.
  plantsChanged: 'plants.changed',
  // A lead was added, changed, moved to another stage, reassigned or deleted.
  opportunitiesChanged: 'opportunities.changed',
  // A timeline entry was added, changed or removed (a note, a stage change, a task event …).
  activitiesChanged: 'activities.changed',
  // Sent to one user: their notifications changed (a new one, or some were read).
  notificationsChanged: 'notifications.changed',
  // A task was added, changed, completed or deleted.
  tasksChanged: 'tasks.changed',
  // A call was started, changed or ended.
  callsChanged: 'calls.changed',
  // Customer mail was read from a mailbox, or one was sent.
  emailsChanged: 'emails.changed',
  // A meeting was planned, changed, closed, or taken over from Google Calendar.
  meetingsChanged: 'meetings.changed',
  // A part of a meeting transcript was read, corrected, or a recording started or stopped.
  meetingTranscriptsChanged: 'meeting-transcripts.changed',
  // A WhatsApp message came or went, its status moved, or a conversation was read or assigned.
  whatsappChanged: 'whatsapp.changed',
  // A bulk sending was made, started, stopped, or handled its next person.
  campaignsChanged: 'campaigns.changed',
  // An inbound lead arrived or was processed, or a lead form or the assignment rule changed.
  inboundLeadsChanged: 'inbound-leads.changed',
  // A tag was added, renamed, merged or deleted.
  tagsChanged: 'tags.changed',
  // Sent to one user: an import of theirs moved on (progress, finished, undone).
  importsChanged: 'imports.changed',
  // A status list managed in Settings changed (account statuses, lead statuses).
  statusListsChanged: 'status-lists.changed',
  // The investor data room changed: content, settings, an investor, or an investor's reading.
  dataRoomChanged: 'data-room.changed',
  // The product name or company name changed.
  brandingChanged: 'branding.changed',
};
