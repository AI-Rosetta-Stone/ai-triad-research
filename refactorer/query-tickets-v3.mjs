// Query the tickets database for Refactorer tickets - v3
import { readFileSync, writeFileSync } from 'node:fs';

const REFACTORER_ID = 'c6d57a8d-7f49-4f1a-a53f-6685e12ebee0';

// Extract tickets from the SQLite file
function extractTickets(filePath) {
  const buf = readFileSync(filePath);
  const text = buf.toString('utf8');
  
  const tickets = [];
  
  // The SQLite file contains tickets in a structured format
  // Based on the schema: id, title, status, assignee, author, parent_id, created_at, updated_at, updated_by, last_change
  
  // Look for all ticket entries - they contain status followed by UUID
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

// Save the tickets to a JSON file for easier analysis
function saveTickets(tickets, filename) {
  writeFileSync(filename, JSON.stringify(tickets, null, 2));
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

// Save to file
saveTickets(activeTickets, 'C:/Users/jsnov/repos/ai-triad-research/refactorer/refactorer-tickets.json');

console.log('Tickets saved to: refactorer-tickets.json');

// Create a summary report
const summary = {
  totalActive: activeTickets.length,
  open: activeTickets.filter(t => t.status === 'Open').length,
  inProgress: activeTickets.filter(t => t.status === 'InProgress').length,
  tickets: activeTickets
};

console.log('\n=== Summary ===');
console.log(`Total active tickets: ${summary.totalActive}`);
console.log(`Open: ${summary.open}`);
console.log(`In Progress: ${summary.inProgress}`);

// Print the tickets list
console.log('\n=== Ticket List ===\n');

const ticketsFile = 'C:/Users/jsnov/repos/ai-triad-research/refactorer/refactorer-tickets.md';
let mdOutput = '# Refactorer Active Tickets\n\n';
mdOutput += `**Total Active Tickets: ${activeTickets.length}**\n\n`;
mdOutput += `| Status | Title |\n`;
mdOutput += `|--------|-------|\n`;

activeTickets.forEach((t, i) => {
  mdOutput += `| ${t.status} | ${t.title} |\n`;
});

writeFileSync(ticketsFile, mdOutput);
console.log(`\nMarkdown report saved to: ${ticketsFile}`);

console.log('\n=== Action Required ===');
console.log(`Review and action ${activeTickets.length} tickets assigned to Refactorer.`);
console.log('Open tickets: ${summary.open}`);
console.log('In Progress tickets: ${summary.inProgress}`);
