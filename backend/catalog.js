export const catalog = {
  BIA: {
    name: "Business Impact Assessment",
    questions: [
      ["bia-1", "Business problem", "Describe the measurable problem, baseline and affected business process."],
      ["bia-2", "Strategic alignment", "Identify the strategic objective and how this demand supports it."],
      ["bia-3", "Business owner", "Name an accountable owner, sponsor and decision responsibilities."],
      ["bia-4", "Expected benefits", "Quantify expected benefits with assumptions and a measurement plan."],
      ["bia-5", "Costs and funding", "Provide implementation and ongoing costs, funding source and approval evidence."],
      ["bia-6", "Stakeholder impact", "Identify impacted teams, users and consultation evidence."],
      ["bia-7", "Delivery plan", "Provide milestones, dependencies, target dates and delivery ownership."],
      ["bia-8", "Business risks", "List business risks with likelihood, impact, mitigations and owners."],
      ["bia-9", "Success measures", "Define KPIs, target values, review dates and measurement owners."],
      ["bia-10", "Change readiness", "Describe training, communications, adoption and operational handover."]
    ]
  },
  PIA: {
    name: "Privacy Impact Assessment",
    questions: [
      ["pia-1", "Personal data inventory", "Identify personal data categories, data subjects, sources and purposes; justify any not-applicable claim."],
      ["pia-2", "Lawful basis", "Document the lawful basis and privacy review owner for each processing purpose."],
      ["pia-3", "Data minimization", "Explain why each data category is needed and what is excluded."],
      ["pia-4", "Notice and consent", "Describe privacy notices, consent requirements and withdrawal handling."],
      ["pia-5", "Retention and deletion", "Define retention periods, deletion mechanisms and accountable owners."],
      ["pia-6", "Access and safeguards", "Describe access restrictions, encryption and review frequency."],
      ["pia-7", "Third parties and transfers", "Identify processors, locations, transfers and contractual safeguards."],
      ["pia-8", "Individual rights", "Explain access, correction and deletion request procedures and response timelines."],
      ["pia-9", "Privacy risks", "Identify privacy risks, severity, mitigations and residual risk acceptance."],
      ["pia-10", "Incident response", "Provide breach detection, escalation, notification and exercise arrangements."]
    ]
  },
  TIA: {
    name: "Technology Impact Assessment",
    questions: [
      ["tia-1", "Solution architecture", "Describe components, boundaries, technology choices and architecture review ownership."],
      ["tia-2", "Integration design", "Document interfaces, contracts, dependencies and integration failure handling."],
      ["tia-3", "Security controls", "Describe authentication, authorization, secrets handling and security review evidence."],
      ["tia-4", "Capacity and performance", "Define traffic estimates, latency targets and load testing plans."],
      ["tia-5", "Resilience and recovery", "Provide availability targets, RTO, RPO, backup and recovery test plans."],
      ["tia-6", "Data lifecycle", "Describe data quality, migration, validation and rollback controls."],
      ["tia-7", "Technology standards", "Document supported platforms, standards compliance and exception approvals."],
      ["tia-8", "Operations and monitoring", "Define service ownership, logging, metrics, alerting and runbooks."],
      ["tia-9", "Delivery assurance", "Describe test coverage, release gates, deployment and rollback plans."],
      ["tia-10", "Technical sustainability", "Describe maintenance, licensing, support lifecycle and decommissioning."]
    ]
  }
};

export const questionIds = Object.values(catalog).flatMap(({ questions }) => questions.map(([id]) => id));
