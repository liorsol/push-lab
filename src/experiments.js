const experiment = (id, name, look, title, body, options = {}, edited) => ({ id, name, look, preset: { title, body, options, ...edited } })

export const EXPERIMENTS = [
  experiment('send-one', 'Send to one', 'Only the chosen device gets it.', 'Just for you', 'Only this device should see this.'),
  experiment('send-all', 'Send to all', 'Every device gets it.', 'Hello everyone', 'All devices should see this.'),
  experiment('personal', 'Personal text', 'Each device shows its own nickname and ID.', 'Hi {nickname}', 'Your device ID starts with {id}.'),
  experiment('edit', 'Edit a notification', 'Send, then edit. The old text should be replaced, not stacked. On an iPhone, wait 30 seconds before editing.', 'Version 1', 'Now edit me.', { renotify: true }, { editTitle: 'Version 2', editBody: 'I was edited.' }),
  experiment('delete-quiet', 'Delete quietly', 'Send, then delete. It should vanish. On an iPhone, wait 30 seconds first; it may still lose permission.', 'Going to vanish', 'Delete me quietly.'),
  experiment('delete-replace', 'Delete with a notice', 'Send, then delete. It should turn into a silent "Message withdrawn". On an iPhone, wait 30 seconds first.', 'Going to be withdrawn', 'Delete me with a notice.'),
  experiment('image', 'Large image', 'A big picture under the text.', 'Picture', 'Look below for an image.', { image: '/app/img/sample-1.png' }),
  experiment('silent', 'Silent', 'No sound and no vibration.', 'Quiet', 'You should not have heard me.', { silent: true }),
  experiment('app-sound', 'App sound', 'Keep the app open and tap "Allow sounds". The app plays its own tone.', 'Listen', 'The app plays the second tone.', { appSound: 1 }),
  experiment('badge', 'Icon badge', 'The number 7 on the app icon.', 'Badge', 'Check the app icon for a 7.', { badge: 7 }),
  experiment('open-url', 'Open a page on tap', 'Tapping opens the app, which then says "Opened from a notification".', 'Tap me', 'I open a specific page.', { url: '/app/?from=notification' }),
  experiment('actions', 'Two buttons', 'Two buttons under the text. The log shows which one was tapped.', 'Yes or no?', 'Pick a button.', { actions: [{ action: 'yes', title: 'Yes' }, { action: 'no', title: 'No' }] }),
  experiment('sticky', 'Stays on screen', 'It stays until you dismiss it.', 'Still here', 'Dismiss me yourself.', { requireInteraction: true }),
  experiment('ttl', 'Expiry', 'Put the phone offline, send, wait a minute, reconnect. Nothing should arrive.', 'Short-lived', 'I expire after 30 seconds.', { ttl: 30 }),
  experiment('urgency', 'Urgency', 'Compare low and high on a locked phone on battery.', 'Priority', 'Sent with low urgency.', { urgency: 'low' }),
  experiment('topic', 'Topic replace', 'Put the phone offline, send, then edit, reconnect. Only the newer one should arrive.', 'Older news', 'You should not see me.', { topic: 'push-lab-news' }, { editTitle: 'Latest news', editBody: 'Only I should arrive.' }),
]
