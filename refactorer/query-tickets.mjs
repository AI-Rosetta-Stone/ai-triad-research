// Query specific tickets from SQLite database by parsing the raw database
import { readFileSync } from 'node:fs';

const ticketsPath = 'C:/Users/jsnov/.interweave-daemon/app-data/tickets/tickets.db';
const targetTicketIds = [615, 578, 581, 587];

function parseTicketsDB(filePath) {
  const buf = readFileSync(filePath);
  const text = buf.toString('utf8', 0, Math.min(buf.length, 10000000)); // First 10MB
  
  // The SQLite database contains tickets in a structured format
  // Tickets are separated by null bytes and other control characters
  // We need to parse the B-Tree pages to extract the data
  
  // From earlier examination, we saw tickets in this format:
  // "Ticket TitleOpen/InProgress/Cancelled/Don UUID"
  // Where UUID is the assignee
  
  const tickets = [];
  const targetSet = new Set(targetTicketIds);
  
  // Split by common delimiters to find ticket entries
  // Look for patterns that match our target ticket IDs
  
  const lines = text.split(/[\x00-\x1F]+/); // Split on control characters
  
  let currentTicket = null;
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    
    // Check if this line contains a ticket ID we're looking for
    for (const id of targetSet) {
      const ticketRef = `t/${id}`;
      if (line.includes(ticketRef)) {
        // This might be the start of a ticket entry
        // Look backwards to find ticket details
        const contextStart = Math.max(0, i - 10);
        const contextLines = lines.slice(contextStart, i);
        
        // Extract ticket details from context
        const ticketInfo = extractTicketFromContext(contextLines, id, ticketRef);
        if (ticketInfo) {
          tickets.push(ticketInfo);
        }
        break;
      }
    }
  }
  
  return tickets;
}

function extractTicketFromContext(lines, id, ticketRef) {
  // Look for ticket structure in the context lines
  let title = '';
  let status = '';
  let assignee = '';
  let description = '';
  
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    
    // Look for status in brackets
    const statusMatch = line.match(/\[(Open|InProgress|Done|Cancelled)\]/);
    if (statusMatch) {
      status = statusMatch[1];
    }
    
    // Look for assignee UUID
    const assigneeMatch = line.match(/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/);
    if (assigneeMatch) {
      assignee = assigneeMatch[1];
    }
    
    // Look for title (the line right before the ticket ID line)
    if (i > 0 && lines[i-1].trim().length > 0 && lines[i-1].trim().length < 500) {
      title = lines[i-1].trim();
    }
  }
  
  return {
    id,
    title: title || '(no title found)',
    status: status || '(no status found)',
    assignee: assignee || '(no assignee found)',
    description: description.replace(/\s+/g, ' ').trim() || '(no description found)'
  };
}

// More robust approach: search for the raw ticket data directly
function extractTicketsDirect(filePath) {
  const buf = readFileSync(filePath);
  const text = buf.toString('utf8', 0, Math.min(buf.length, 15000000)); // First 15MB
  
  const tickets = [];
  const targetSet = new Set(targetTicketIds);
  
  // Search for each target ticket ID in the text
  for (const id of targetSet) {
    const ticketRef = `t/${id}`;
    const pos = text.indexOf(ticketRef);
    
    if (pos === -1) continue;
    
    // Extract context around this ticket (5000 chars before and after)
    const contextStart = Math.max(0, pos - 5000);
    const contextEnd = Math.min(text.length, pos + 5000);
    const context = text.slice(contextStart, contextEnd);
    
    // Extract ticket details from context
    const ticketInfo = extractTicketFromContext(context.split(/\r?\n/), id, ticketRef);
    if (ticketInfo) {
      tickets.push(ticketInfo);
    }
  }
  
  return tickets;
}

// Main execution
console.log('Extracting tickets from:', ticketsPath);
console.log('Looking for tickets:', targetTicketIds);
console.log('');

const tickets = extractTicketsDirect(ticketsPath);

console.log(`Found ${tickets.length} tickets:\n`);

for (const ticket of tickets) {
  console.log(`Ticket: t/${ticket.id}`);
  console.log(`Title: ${ticket.title}`);
  console.log(`Status: ${ticket.status}`);
  console.log(`Assignee: ${ticket.assignee}`);
  console.log(`Description: ${ticket.description}`);
  console.log('');
}

if (tickets.length === 0) {
  console.log('No tickets found. Let me check the raw database structure...');
  
  // Print some sample content to understand the format better
  const buf = readFileSync(ticketsPath);
  const text = buf.toString('utf8', 0, Math.min(buf.length, 50000));
  console.log('\nSample database content (first 50KB):');
  console.log(text.replace(/\x00/g, ' [NULL] ').replace(/\r?\n/g, '\n'));
}
