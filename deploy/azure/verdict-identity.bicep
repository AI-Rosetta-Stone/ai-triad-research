// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ═══════════════════════════════════════════════════════════════════════════════
// t/1464 (t/1238 option B, part C): the READ-ONLY identity the what-if verdict workflow signs in as.
//
// DRAFT. NOT DEPLOYED, NOT REFERENCED by main.bicep or any workflow's apply path. Creating an identity, a
// credential and a role is the PI's decision (TL, t/1238#4). Nothing here runs until the PI says so.
//
// What this file creates (and nothing else):
//   1. ONE user-assigned managed identity (no secret, no certificate, no API permissions, no redirects).
//   2. ONE federated credential on it: issuer GitHub Actions, audience api://AzureADTokenExchange, subject
//      repo:AI-Rosetta-Stone/ai-triad-research:environment:verdict-prod. Only a run of the verdict job, in
//      that environment, can get a token. The environment is the gate (required reviewer, not the dispatcher;
//      deployment branch rule: main only). A run of any other job, workflow, branch or fork cannot.
//   3. ONE custom role = the built-in Reader action set (*/read) + Microsoft.Resources/deployments/whatIf/action
//      + Microsoft.Resources/deployments/read. No write, no delete, no `action` wildcard, no data actions.
//      The only non-read action is whatIf/action, and az what-if writes nothing.
//   4. ONE role assignment of that role to that identity at the ai-triad RESOURCE GROUP (the role's
//      assignableScopes is that group too, so it cannot be assigned wider by mistake).
//
// DEVIATION FROM THE SPEC TEXT (Security's checklist says "app registration"; t/1238#5 C), for Security to accept or refuse:
//   A user-assigned managed identity with a federated credential is the same trust object for azure/login
//   (client id + federated subject, no secret), but it is a plain ARM resource: this file can create it with
//   Microsoft.ManagedIdentity, no Microsoft Graph Bicep extension, and no Entra directory rights for whoever
//   deploys it. An Entra app registration cannot be created from a resource-group template at all. If an app
//   registration is required, the equivalent is `az ad app create` + `az ad sp create` + `az ad app
//   federated-credential create` with the same subject, plus the same role and an assignment of it to that
//   service principal (this file would then be reduced to the role and assignment). The rights listed to the
//   PI are the same either way.
//
// WHO CAN DEPLOY IT: creating a role definition and a role assignment needs Microsoft.Authorization/*/write
// on the group (Owner or User Access Administrator). The deploy identity is not that and must not be made so
// for this: a person with Owner on the group runs it, once, after the PI's go:
//   az deployment group what-if -g ai-triad -f deploy/azure/verdict-identity.bicep   (read the result first)
//   az deployment group create  -g ai-triad -f deploy/azure/verdict-identity.bicep -o none
//
// AFTER IT EXISTS (checklist, not automated):
//   * Read back: `az role assignment list --assignee <principalId> --all` shows exactly ONE assignment, scope
//     = the ai-triad group, role = the custom role below. Post it on t/1464.
//   * Create the GitHub environment verdict-prod: required reviewer(s) who are NOT the dispatcher, "prevent
//     self-review" ON, deployment branches = main only. Set the repository secret VERDICT_AZURE_CLIENT_ID
//     to the clientId output (AZURE_TENANT_ID and AZURE_SUBSCRIPTION_ID are reused).
//   * VERIFY THE ROLE before relying on it: dispatch whatif-verdict.yml once with an empty `intended` and read
//     that the what-if ran (a role missing an action fails with AuthorizationFailed, not a bad verdict). If
//     validate is needed, add Microsoft.Resources/deployments/validate/action here as a reviewed change; do
//     not widen the role in the portal.
//
// Parameters are fixed to this repository on purpose: a fork's workflow cannot match the subject.
// ═══════════════════════════════════════════════════════════════════════════════

@description('Azure region for the identity')
param location string = resourceGroup().location

@description('Tags, the same object main.bicep stamps on prod resources')
param tags object = {
  project: 'ai-triad-research'
  environment: 'production'
  'managed-by': 'bicep'
}

@description('GitHub repository the federated credential trusts, owner/name')
param githubRepository string = 'AI-Rosetta-Stone/ai-triad-research'

@description('GitHub environment the verdict job runs in. The federated subject is bound to it.')
param githubEnvironment string = 'verdict-prod'

var identityName = 'id-aitriad-whatif-verdict'
var roleName = 'AI Triad what-if verdict reader'

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: identityName
  location: location
  tags: tags
}

resource federatedCredential 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {
  parent: identity
  name: 'github-${githubEnvironment}'
  properties: {
    issuer: 'https://token.actions.githubusercontent.com'
    subject: 'repo:${githubRepository}:environment:${githubEnvironment}'
    audiences: [
      'api://AzureADTokenExchange'
    ]
  }
}

resource whatIfReaderRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'ai-triad-whatif-verdict-reader')
  properties: {
    roleName: roleName
    description: 'Read everything in this resource group (the built-in Reader set) and run a deployment what-if. Writes nothing. t/1464.'
    type: 'CustomRole'
    permissions: [
      {
        actions: [
          '*/read'
          'Microsoft.Resources/deployments/read'
          'Microsoft.Resources/deployments/whatIf/action'
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
    assignableScopes: [
      resourceGroup().id
    ]
  }
}

resource whatIfReaderAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, identity.id, whatIfReaderRole.id)
  properties: {
    roleDefinitionId: whatIfReaderRole.id
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    description: 't/1464: the what-if verdict workflow (environment ${githubEnvironment}) reads the group and runs what-if. Nothing else.'
  }
}

@description('Set as the repository secret VERDICT_AZURE_CLIENT_ID (an id, not a credential)')
output clientId string = identity.properties.clientId

@description('For the role-assignment read-back')
output principalId string = identity.properties.principalId

@description('The federated subject, for the PI item and the read-back')
output federatedSubject string = federatedCredential.properties.subject
