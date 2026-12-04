/**
 * The State workbook's 'Application Stage' values, one line per value it prints. A value not in
 * the table fails the build. "Placed in Service" and "Extended", in either spelling of each, are in
 * service (the extract's rows of 1990 read Extended); "Preliminary Reservation" is not.
 */
export const WORKBOOK_STAGES: Readonly<Record<string, 'inService' | 'notInService'>> = {
  'Placed in Service': 'inService',
  'Placed In Service': 'inService',
  EXTENDED: 'inService',
  Extended: 'inService',
  'Preliminary Reservation': 'notInService'
};
