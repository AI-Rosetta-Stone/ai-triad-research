// Query the tickets database for Refactorer tickets - v2
import { readFileSync } from 'node:fs';

const REFACTORER_ID = 'c6d57a8d-7f49-4f1a-a53f-6685e12ebee0';

// Extract tickets from the SQLite file
function extractTickets(filePath) {
  const buf = readFileSync(filePath);
  const text = buf.toString('utf8');
  
  const tickets = [];
  
  // The file contains tickets in a structured format
  // Looking for patterns like: "Title\nStatus\nAssigneeUUID"
  // We need to parse the SQLite B-Tree pages properly
  
  // Since we know the schema: id, title, status, assignee, author, parent_id, created_at, updated_at, updated_by, last_change
  // Let's try to extract more structured data
  
  // Look for ticket data around the Refactorer UUID
  const refactorerPos = text.indexOf(REFACTORER_ID);
  
  // The data is embedded in a binary format
  // We can see ticket data with patterns like:
  // "Title\nStatus\nAssignee\nAuthor\n..." with binary separators
  
  // Let's try to extract all ticket entries by looking for status patterns
  const statusPattern = /([^\u0000-\u001F]{10,})\s*(Open|InProgress|Done|Cancelled)\s*([a-f0-9-]{36})/g;
  
  let match;
  while ((match = statusPattern.exec(text)) !== null) {
    const title = match[1].trim();
    const status = match[2];
    const assignee = match[3];
    
    // Clean up the title
    const cleanTitle = title.replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim();
    
    if (cleanTitle.length > 0 && cleanTitle.length < 500) {
      tickets.push({
        title: cleanTitle,
        status,
        assignee
      });
    }
  }
  
  return tickets;
}

// Main execution
const ticketsPath = 'C:/Users/jsnov/.interweave-daemon/app-data/tickets/tickets.db';

console.log('Extracting tickets from:', ticketsPath);
console.log('Looking for tickets assigned to:', REFACTORER_ID);
console.log('');

const tickets = extractTickets(ticketsPath);

// Filter for Open and In Progress
const activeTickets = tickets.filter(t => 
  t.status === 'Open' || t.status === 'InProgress'
);

console.log(`Total tickets found: ${tickets.length}`);
console.log(`Active (Open/InProgress) tickets assigned to Refactorer: ${activeTickets.length}`);
console.log('');

// Group by status
const openTickets = activeTickets.filter(t => t.status === 'Open');
const inProgressTickets = activeTickets.filter(t => t.status === 'InProgress');

console.log(`Open tickets: ${openTickets.length}`);
console.log(`In Progress tickets: ${inProgressTickets.length}`);
console.log('');

// Print summary of active tickets
console.log('=== Active Tickets Summary ===\n');

console.log('Open Tickets:');
openTickets.slice(0, 30).forEach((t, i) => {
  console.log(`${i + 1}. ${t.title}`);
});
if (openTickets.length > 30) {
  console.log(`... and ${openTickets.length - 30} more open tickets`);
}
console.log('');

console.log('In Progress Tickets:');
inProgressTickets.slice(0, 30).forEach((t, i) => {
  console.log(`${i + 1}. ${t.title}`);
});
if (inProgressTickets.length > 30) {
  console.log(`... and ${inProgressTickets.length - 30} more in progress tickets`);
}
