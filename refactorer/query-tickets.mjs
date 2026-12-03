// Query the tickets database for Refactorer tickets
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const REFACTORER_ID = 'c6d57a8d-7f49-4f1a-a53f-6685e12ebee0';

// Parse SQLite B-Tree page to extract ticket data
function parseTicketsDb(filePath) {
  const buf = readFileSync(filePath);
  
  // SQLite header is 100 bytes
  const pageSize = buf.readUInt16BE(16);
  console.log(`Page size: ${pageSize}`);
  
  // The database contains tables in B-Tree format
  // We need to parse the B-Tree pages to extract the data
  
  // For simplicity, let's use a different approach - search for the text pattern
  // in the raw file since we already saw the ticket data is embedded
  
  const text = buf.toString('utf8', 0, Math.min(buf.length, 1000000)); // First 1MB
  
  // Find ticket patterns
  // Ticket structure from schema: id, title, status, assignee, author, parent_id, created_at, updated_at, updated_by, last_change
  // We can see tickets in the file with format:
  // "Open" or "InProgress" followed by UUID assignee
  
  const tickets = [];
  
  // Use a regex to find ticket entries
  // Looking for status followed by assignee UUID
  const statusPattern = /(Open|InProgress|Done|Cancelled)/g;
  const uuidPattern = /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/g;
  
  // Let's try a simpler approach - search for the Refactorer UUID in the file
  const refactorerPos = text.indexOf(REFACTORER_ID);
  console.log(`Found Refactorer UUID at position: ${refactorerPos}`);
  
  // Extract ticket data around that position
  if (refactorerPos > 0) {
    // Go back to find the start of the ticket
    const contextStart = Math.max(0, refactorerPos - 500);
    const contextEnd = Math.min(text.length, refactorerPos + 500);
    const context = text.slice(contextStart, contextEnd);
    console.log('Context around Refactorer:', context.replace(/\n/g, '\\n').replace(/\r/g, '\\r').slice(0, 500));
  }
  
  // Let's try to find all tickets by looking for status patterns
  const ticketPattern = /([A-Za-z0-9\s,]+?)\s*(Open|InProgress|Done|Cancelled)\s*([a-f0-9-]{36})/gi;
  let match;
  while ((match = ticketPattern.exec(text)) !== null) {
    const title = match[1].trim();
    const status = match[2];
    const assignee = match[3];
    
    if (assignee === REFACTORER_ID) {
      tickets.push({ title, status, assignee });
    }
  }
  
  return tickets;
}

// More robust approach: use the SQLite file structure
// Since we know it's a valid SQLite file, let's try to extract the data
function extractTickets(filePath) {
  const buf = readFileSync(filePath);
  const text = buf.toString('utf8');
  
  const tickets = [];
  
  // The file contains tickets in a structured format
  // We can see patterns like:
  // "TitleOpenUUID" or "TitleInProgressUUID"
  
  // Let's try to extract all tickets by finding status markers
  const statusPattern = /([^\u0000-\u001F]{10,})\s*(Open|InProgress|Done|Cancelled)\s*([a-f0-9-]{36})/g;
  
  let match;
  while ((match = statusPattern.exec(text)) !== null) {
    const title = match[1].trim();
    const status = match[2];
    const assignee = match[3];
    
    // Clean up the title (remove extra whitespace, control chars)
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

if (activeTickets.length === 0) {
  console.log('No active tickets found. Let me try a more comprehensive search...');
  
  // Let's print all tickets to understand the format better
  console.log('All tickets (first 20):');
  tickets.slice(0, 20).forEach((t, i) => {
    console.log(`${i + 1}. [${t.status}] ${t.title} (assignee: ${t.assignee.slice(0, 20)}...)`);
  });
} else {
  console.log('Active tickets:');
  activeTickets.forEach(t => {
    console.log(`- [${t.status}] ${t.title}`);
    console.log(`  Assignee: ${t.assignee}`);
    console.log('');
  });
}
