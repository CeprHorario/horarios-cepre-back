import { Module } from '@nestjs/common';
import { AreaModule } from './areas/area.module';
import { AreaCourseHourModule } from './area-course-hour/area-course-hour.module';
import { CourseModule } from './courses/course.module';
import { SedeModule } from './sedes/sede.module';
import { ShiftModule } from './shifts/shift.module';
import { HourSessionModule } from './hour-session/hour-session.module';
import { UsersModule } from './users/users.module';
import { UserProfileModule } from './user-profile/user-profile.module';
import { TeacherModule } from './teachers/teacher.module';
import { CoordinatorModule } from './coordinators/coordinator.module';
import { SupervisorModule } from './supervisors/supervisor.module';
import { MonitorModule } from './monitors/monitor.module';
import { ClassModule } from './classes/class.module';
import { ScheduleModule } from './schedules/schedules.module';
import { ImportsModule } from './imports/imports.module';
import { ClassSessionRecordsModule } from './class-session-records/class-session-records.module';
import { SessionFilesModule } from './session-files/session-files.module';
import { IncidencesModule } from './incidences/incidences.module';
import { OperationsModule } from './operations/operations.module';
import { GeneradorModule } from './generador/generador.module';

@Module({
  imports: [
    GeneradorModule,
    ClassSessionRecordsModule, SessionFilesModule, IncidencesModule, OperationsModule,
    AreaModule, AreaCourseHourModule, CourseModule, SedeModule, ShiftModule,
    HourSessionModule, UsersModule, UserProfileModule, TeacherModule,
    CoordinatorModule, SupervisorModule, MonitorModule, ClassModule, ScheduleModule, ImportsModule,
  ],
})
export class ModulesModule {}
